import "server-only";

import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  lt,
  ne,
  not,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import { db } from "@/server/db";
import {
  adminAuditEvent,
  collaborationAsset,
  collaborationLifecycleRegistration,
  collaborationLifecycleSubject,
  collaborationOperation,
  collaborationProjectionTombstone,
  collaborationRoom,
  collaborationRoomInvite,
  collaborationRoomMember,
  collaborationSnapshot,
  deferredFileCleanup,
  fileRecord,
  maintenanceRun,
  scene,
  sharedScene,
  user,
} from "@/server/db/schema";
import { QUERIES } from "@/server/db/queries";
import { retireAccount } from "@/server/admin/retirement";
import { lockRoom, lockRoomId } from "@/server/collab/rooms";
import { purgeEndedRoomRecords } from "@/server/collab/authority-projection";
import { readReferencedSceneAssetIds } from "@/server/scene/referenced-assets";
import {
  referencedStorageKeys,
  STORAGE_ORPHAN_REASON,
} from "@/server/storage/orphans";
import {
  collectUserStorageKeys,
  enqueueStorageKeyCleanup,
} from "@/server/storage/reclaim";

/**
 * Maintenance work as named jobs. Each job owns exactly one responsibility and
 * its own failure: the runner catches per job, so one broken step can no
 * longer stop every step queued behind it (the old single-try handler let a
 * failure in the first step silently skip the rest — including the queue that
 * asset deletion depends on).
 *
 * Ordering contract: every job that can enqueue deferred deletions must run
 * before the queue drain, and the drain reads the queue at the moment it
 * runs — keys enqueued earlier in the same run are processed in that run.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Advisory lock key for single-flighting the whole maintenance run. */
export const MAINTENANCE_LOCK_KEY = 727_431_601;

type JobDetail = Record<string, unknown>;

type JobOutcome =
  | { name: string; status: "ok"; detail: JobDetail }
  | { name: string; status: "error"; error: string; detail?: JobDetail };

/**
 * A job failure that still has partial results worth reporting — thrown so the
 * runner marks the job failed without discarding what did happen (e.g. which
 * accounts a purge already deleted before a later one threw).
 */
export class MaintenanceJobError extends Error {
  constructor(
    message: string,
    readonly detail: JobDetail,
  ) {
    super(message);
  }
}

export type MaintenanceDeps = {
  /** Deletes one storage object; throws when the provider refuses. */
  deleteStorageFile: (key: string) => Promise<void>;
  now: () => Date;
};

export type MaintenanceJob = {
  name: string;
  run: (deps: MaintenanceDeps) => Promise<JobDetail>;
};

export type MaintenanceReport = {
  jobs: JobOutcome[];
  failed: number;
};

export async function runMaintenanceJobs(
  jobs: readonly MaintenanceJob[],
  deps: MaintenanceDeps,
): Promise<MaintenanceReport> {
  const outcomes: JobOutcome[] = [];
  for (const job of jobs) {
    try {
      outcomes.push({
        name: job.name,
        status: "ok",
        detail: await job.run(deps),
      });
    } catch (error) {
      console.error(`Maintenance job failed: ${job.name}`, error);
      outcomes.push({
        name: job.name,
        status: "error",
        error: String(error),
        ...(error instanceof MaintenanceJobError
          ? { detail: error.detail }
          : {}),
      });
    }
  }
  return {
    jobs: outcomes,
    failed: outcomes.filter((outcome) => outcome.status === "error").length,
  };
}

export type ExpiredSharedScenesOptions = {
  /** Shared scenes reclaimed per run (oldest first). */
  maxSharedScenes?: number;
  /**
   * Asset objects enqueued per run, sized to the same run's drain capacity
   * (same rationale as room retention). The first scene may exceed it on its
   * own — shared scenes have no schema cap on records, and refusing one
   * forever would starve it.
   */
  maxObjects?: number;
  /**
   * Absolute cutoff, from the route's execution envelope. This job runs
   * first, so a backlog here must not eat the budget every job behind it
   * (including the drain) needs to run at all.
   */
  deadlineAt?: Date;
};

/**
 * Reclaims shared scenes past their 30-day retention, bounded like every
 * other maintenance job: a backlog is worked through oldest-first across
 * runs instead of one unbounded run that starves the jobs queued behind it.
 *
 * Each scene is reclaimed in its own transaction with the shared-scene row
 * locked `FOR UPDATE`, its storage keys inserted into the cleanup outbox,
 * and the row deleted — the standard deletion shape (see
 * `collectUserStorageKeys`). The lock is what closes the upload race: a
 * `file_record` insert needs the parent's `FOR KEY SHARE`, which conflicts
 * with the lock, so no new key can land between key collection and the
 * cascade that would orphan its object. No storage call happens inline; the
 * drain — always ordered after this job — deletes the objects, so per-scene
 * work is database-only and the between-scene deadline/budget checks bound
 * the run for real.
 */
export function createExpiredSharedScenesJob(
  options: ExpiredSharedScenesOptions = {},
): MaintenanceJob {
  const { maxSharedScenes = 200, maxObjects = 500, deadlineAt } = options;
  return {
    name: "expired-shared-scenes",
    run: async (deps) => {
      const cutoff = new Date(deps.now().getTime() - 30 * DAY_MS);
      const ids = await QUERIES.getSharedSceneIdsOlderThan(
        cutoff,
        maxSharedScenes + 1,
      );
      const truncatedScenes = ids.length > maxSharedScenes;
      const deadlineMs = deadlineAt?.getTime() ?? Number.POSITIVE_INFINITY;

      let deletedSharedScenes = 0;
      let enqueuedObjects = 0;
      let budgetExhausted = false;

      type ReclaimOutcome =
        | { kind: "reclaimed"; enqueued: number }
        /** Would push the run past the object budget; left for the next run. */
        | { kind: "deferred" };

      for (const sharedSceneId of ids.slice(0, maxSharedScenes)) {
        if (
          deps.now().getTime() >= deadlineMs ||
          (enqueuedObjects > 0 && enqueuedObjects >= maxObjects)
        ) {
          budgetExhausted = true;
          break;
        }
        const now = deps.now();
        const outcome = await db.transaction(
          async (tx): Promise<ReclaimOutcome | null> => {
            const [row] = await tx
              .select({ createdAt: sharedScene.createdAt })
              .from(sharedScene)
              .where(eq(sharedScene.sharedSceneId, sharedSceneId))
              .for("update");
            // Gone (a rollback or another run got here first): nothing to do.
            if (!row || row.createdAt >= cutoff) return null;

            // Scenes are reclaimed whole, so the budget check probes the
            // scene's own count before touching anything (same shape as room
            // retention): records are uncapped, and admitting a scene on the
            // running total alone would let one oversized non-first scene
            // blow past the budget. Only the run's first scene may exceed it
            // — refusing it would starve it forever.
            const [tally] = await tx
              .select({ count: sql<number>`count(*)::int` })
              .from(fileRecord)
              .where(eq(fileRecord.sharedSceneId, sharedSceneId));
            const recordCount = tally?.count ?? 0;
            if (
              enqueuedObjects > 0 &&
              enqueuedObjects + recordCount > maxObjects
            ) {
              return { kind: "deferred" };
            }

            const records = await tx
              .select({ key: fileRecord.utFileKey })
              .from(fileRecord)
              .where(eq(fileRecord.sharedSceneId, sharedSceneId));
            const count = await enqueueStorageKeyCleanup(
              tx,
              records.map((record) => record.key),
              "sharedScene_expired",
              { sharedSceneId },
              now,
            );
            await tx
              .delete(sharedScene)
              .where(eq(sharedScene.sharedSceneId, sharedSceneId));
            return { kind: "reclaimed", enqueued: count };
          },
        );
        if (!outcome) continue;
        if (outcome.kind === "deferred") {
          budgetExhausted = true;
          break;
        }
        deletedSharedScenes += 1;
        enqueuedObjects += outcome.enqueued;
      }

      return {
        deletedSharedScenes,
        enqueuedObjects,
        truncated: truncatedScenes || budgetExhausted,
      };
    },
  };
}

export const expiredSessionsJob: MaintenanceJob = {
  name: "expired-sessions",
  run: async (deps) => {
    const deleted = await QUERIES.deleteExpiredSessions(deps.now());
    return { deletedSessions: deleted.length };
  },
};

const expiredVerificationsJob: MaintenanceJob = {
  name: "expired-verifications",
  run: async (deps) => {
    const deleted = await QUERIES.deleteExpiredVerifications(deps.now());
    return { deletedVerifications: deleted.length };
  },
};

/**
 * Only `done` rows: a `failed` row is the last pointer to a storage object
 * that was never deleted, so it stays — listed in the admin console — until an
 * operator retries it. Failed rows exist only after five weeks of refusals.
 */
const purgeFinishedQueueRowsJob: MaintenanceJob = {
  name: "purge-finished-queue-rows",
  run: async (deps) => {
    const cutoff = new Date(deps.now().getTime() - 30 * DAY_MS);
    const purged = await QUERIES.purgeDeferredFileCleanupOlderThan(cutoff, [
      "done",
    ]);
    return { purgedRows: purged.length };
  },
};

/** How long each kind of bookkeeping row outlives its purpose. */
const RECORD_RETENTION = {
  adminAuditEventsMs: 365 * DAY_MS,
  maintenanceRunsMs: 180 * DAY_MS,
  /** Replay window of a storage operation receipt (`resultRetentionMs`). */
  operationReceiptsMs: DAY_MS,
  retiredSubjectsMs: 30 * DAY_MS,
  endedRoomsMs: 90 * DAY_MS,
  revokedListRowsMs: 30 * DAY_MS,
} as const;
/** Rows deleted per kind per run; a backlog drains over later runs. */
const RECORD_RETENTION_BATCH = 5_000;

/**
 * Deletes bookkeeping rows that nothing reads any more, so no table grows for
 * the life of the deployment. Each rule keeps what an invariant still needs:
 *
 * - Operation receipts only replay within 24 h; pending ones stay.
 * - A lifecycle subject goes once its account or scene row is gone and it is
 *   either unfrozen or retired 30 days ago. Without the row, identity and
 *   registration still refuse (they require the user or scene row), and a
 *   frozen, unretired subject — a retirement in flight — is never touched.
 * - An ended room row goes 90 days after it ended, once its storage is fenced
 *   and retention has reclaimed its data. Its creation fence stays: a fence
 *   without a room still refuses the roomId (`refuseUsedRoomId`).
 * - Revoked member and invitation list rows go 30 days after revocation; late
 *   projection events they refuse cannot outlive the Room's 24 h abandonment.
 */
export const recordRetentionJob: MaintenanceJob = {
  name: "record-retention",
  run: async (deps) => {
    const ago = (ms: number) => new Date(deps.now().getTime() - ms);
    const B = RECORD_RETENTION_BATCH;

    const auditEvents = await db
      .delete(adminAuditEvent)
      .where(
        inArray(
          adminAuditEvent.id,
          db
            .select({ id: adminAuditEvent.id })
            .from(adminAuditEvent)
            .where(
              lt(
                adminAuditEvent.occurredAt,
                ago(RECORD_RETENTION.adminAuditEventsMs),
              ),
            )
            .limit(B),
        ),
      )
      .returning({ id: adminAuditEvent.id });

    const maintenanceRuns = await db
      .delete(maintenanceRun)
      .where(
        lt(maintenanceRun.startedAt, ago(RECORD_RETENTION.maintenanceRunsMs)),
      )
      .returning({ id: maintenanceRun.id });

    const operations = await db
      .delete(collaborationOperation)
      .where(
        inArray(
          collaborationOperation.operationId,
          db
            .select({ id: collaborationOperation.operationId })
            .from(collaborationOperation)
            .where(
              lt(
                collaborationOperation.terminalAt,
                ago(RECORD_RETENTION.operationReceiptsMs),
              ),
            )
            .limit(B),
        ),
      )
      .returning({ id: collaborationOperation.operationId });

    const subjects = collaborationLifecycleSubject;
    const targetGone = or(
      and(
        eq(subjects.kind, "account"),
        notExists(
          db
            .select({ one: sql`1` })
            .from(user)
            .where(eq(user.id, subjects.subject)),
        ),
      ),
      and(
        eq(subjects.kind, "scene"),
        notExists(
          db
            .select({ one: sql`1` })
            .from(scene)
            .where(eq(scene.id, subjects.sceneId)),
        ),
      ),
    );
    const settled = or(
      eq(subjects.frozen, false),
      and(
        eq(subjects.retired, true),
        or(
          isNull(subjects.frozenAt),
          lt(subjects.frozenAt, ago(RECORD_RETENTION.retiredSubjectsMs)),
        ),
      ),
    );
    const retiredSubjects = await db
      .delete(subjects)
      .where(
        inArray(
          subjects.scope,
          db
            .select({ scope: subjects.scope })
            .from(subjects)
            .where(and(targetGone, settled))
            .limit(B),
        ),
      )
      .returning({ scope: subjects.scope });

    const endedRooms = await db
      .delete(collaborationRoom)
      .where(
        inArray(
          collaborationRoom.roomId,
          db
            .select({ roomId: collaborationRoom.roomId })
            .from(collaborationRoom)
            .where(
              and(
                eq(collaborationRoom.status, "ended"),
                eq(collaborationRoom.storageState, "ended"),
                lt(
                  collaborationRoom.endedAt,
                  ago(RECORD_RETENTION.endedRoomsMs),
                ),
                not(roomHoldsData()),
              ),
            )
            .limit(B),
        ),
      )
      .returning({ roomId: collaborationRoom.roomId });

    const revokedCutoff = ago(RECORD_RETENTION.revokedListRowsMs);
    const revokedMembers = await db
      .delete(collaborationRoomMember)
      .where(
        inArray(
          collaborationRoomMember.id,
          db
            .select({ id: collaborationRoomMember.id })
            .from(collaborationRoomMember)
            .where(lt(collaborationRoomMember.revokedAt, revokedCutoff))
            .limit(B),
        ),
      )
      .returning({ id: collaborationRoomMember.id });
    // Composite key, so unbatched; live invitations per room are capped at 200.
    const revokedInvites = await db
      .delete(collaborationRoomInvite)
      .where(lt(collaborationRoomInvite.revokedAt, revokedCutoff))
      .returning({ roomId: collaborationRoomInvite.roomId });

    return {
      auditEvents: auditEvents.length,
      maintenanceRuns: maintenanceRuns.length,
      operationReceipts: operations.length,
      lifecycleSubjects: retiredSubjects.length,
      endedRooms: endedRooms.length,
      revokedMembers: revokedMembers.length,
      revokedInvites: revokedInvites.length,
    };
  },
};

export type UnreferencedAssetGcOptions = {
  /** Scenes inspected per run. */
  maxScenes?: number;
  /** Records reclaimed per run. */
  maxRecords?: number;
  /**
   * Records younger than this are left alone. A fresh record is usually an
   * in-flight save that has uploaded but not yet committed the document; the
   * save-time validation makes deleting one recoverable, but skipping it
   * avoids failing that save at all.
   */
  graceMs?: number;
  /**
   * Report the records a real run would reclaim without deleting or
   * enqueuing anything. Reads without the scene row lock.
   */
  dryRun?: boolean;
};

/**
 * Reclaims `file_record` rows (and their storage objects) that the committed
 * scene document no longer references — the accumulation that canonical asset identity
 * change surfaced. Shares `readReferencedSceneAssetIds` with save-time
 * validation and aborted-save cleanup so "referenced" has exactly one meaning,
 * and takes the same scene row lock so it serializes with both.
 *
 * The storage keys of reclaimed records are enqueued to the deferred-cleanup
 * queue **inside the same transaction** that deletes the records: after the
 * commit the record row is gone, so the queue row is the only durable pointer
 * to the object. The drain job — always ordered after this one — deletes the
 * objects in the same run. Deleting inline here instead would lose every
 * not-yet-deleted key if the process died between the commit and the delete.
 *
 * Bounded (scenes, records) and idempotent: a rerun after a full sweep finds
 * nothing to delete.
 */
export function createUnreferencedAssetGcJob(
  options: UnreferencedAssetGcOptions = {},
): MaintenanceJob {
  const {
    maxScenes = 200,
    maxRecords = 500,
    graceMs = DAY_MS,
    dryRun = false,
  } = options;
  return {
    name: "unreferenced-asset-gc",
    run: async (deps) => {
      const graceCutoff = new Date(deps.now().getTime() - graceMs);
      // A bounded random sample, taken in SQL: no scene can sit permanently
      // outside a fixed first batch (referenced records keep their scene in
      // the candidate set forever, so a stable prefix would starve everything
      // behind it) — and the full candidate id set never enters memory.
      const sceneIds = await QUERIES.sampleSceneIdsWithFileRecords(
        maxScenes + 1,
      );
      const truncatedScenes = sceneIds.length > maxScenes;

      let scenesScanned = 0;
      let unreadableScenes = 0;
      let reclaimedRecords = 0;
      const reclaimable: JobDetail[] = [];

      for (const sceneId of sceneIds.slice(0, maxScenes)) {
        if (reclaimedRecords >= maxRecords) break;
        const budget = maxRecords - reclaimedRecords;
        const result = await db.transaction(async (tx) => {
          const sceneQuery = tx
            .select({ sceneData: scene.sceneData })
            .from(scene)
            .where(eq(scene.id, sceneId));
          const [row] = dryRun
            ? await sceneQuery
            : await sceneQuery.for("update");
          // Scene gone: its records went with it via cascade.
          if (!row) return { reclaimed: 0, unreadable: false };

          const referenced = await readReferencedSceneAssetIds(row.sceneData);
          // Unreadable document: retain everything, same rule as cleanup.
          if (referenced === null) return { reclaimed: 0, unreadable: true };

          const records = await tx
            .select({
              id: fileRecord.id,
              utFileKey: fileRecord.utFileKey,
              excalidrawFileId: fileRecord.excalidrawFileId,
              createdAt: fileRecord.createdAt,
            })
            .from(fileRecord)
            .where(eq(fileRecord.sceneId, sceneId));
          const stale = records
            .filter(
              (record) =>
                !referenced.has(record.excalidrawFileId) &&
                record.createdAt < graceCutoff,
            )
            .slice(0, budget);
          if (dryRun) {
            for (const record of stale) {
              reclaimable.push({
                sceneId,
                fileId: record.excalidrawFileId,
                utFileKey: record.utFileKey,
              });
            }
          } else if (stale.length > 0) {
            await tx.delete(fileRecord).where(
              inArray(
                fileRecord.id,
                stale.map((record) => record.id),
              ),
            );
            await tx.insert(deferredFileCleanup).values(
              stale.map((record) => ({
                utFileKey: record.utFileKey,
                reason: "unreferenced-asset-gc",
                context: JSON.stringify({ sceneId }),
                attempts: 0,
                nextAttemptAt: deps.now(),
                status: "pending" as const,
              })),
            );
          }
          return { reclaimed: stale.length, unreadable: false };
        });

        scenesScanned += 1;
        if (result.unreadable) unreadableScenes += 1;
        reclaimedRecords += result.reclaimed;
      }

      return {
        scenesScanned,
        unreadableScenes,
        truncated: truncatedScenes || reclaimedRecords >= maxRecords,
        ...(dryRun
          ? {
              dryRun: true,
              reclaimableRecords: reclaimedRecords,
              records: reclaimable,
            }
          : {
              deletedRecords: reclaimedRecords,
              enqueuedObjects: reclaimedRecords,
            }),
      };
    },
  };
}

/**
 * A room still holding snapshot, asset, per-person list rows, operations,
 * registrations, or a name — what room retention reclaims once it has ended.
 */
export function roomHoldsData(): SQL {
  return (
    or(
      exists(
        db
          .select({ one: sql`1` })
          .from(collaborationSnapshot)
          .where(eq(collaborationSnapshot.roomId, collaborationRoom.roomId)),
      ),
      exists(
        db
          .select({ one: sql`1` })
          .from(collaborationAsset)
          .where(eq(collaborationAsset.roomId, collaborationRoom.roomId)),
      ),
      // Per-person list rows and the room name the cleanup did not reach.
      exists(
        db
          .select({ one: sql`1` })
          .from(collaborationRoomMember)
          .where(eq(collaborationRoomMember.roomId, collaborationRoom.roomId)),
      ),
      exists(
        db
          .select({ one: sql`1` })
          .from(collaborationRoomInvite)
          .where(eq(collaborationRoomInvite.roomId, collaborationRoom.roomId)),
      ),
      exists(
        db
          .select({ one: sql`1` })
          .from(collaborationProjectionTombstone)
          .where(
            eq(
              collaborationProjectionTombstone.roomId,
              collaborationRoom.roomId,
            ),
          ),
      ),
      exists(
        db
          .select({ one: sql`1` })
          .from(collaborationOperation)
          .where(eq(collaborationOperation.roomId, collaborationRoom.roomId)),
      ),
      exists(
        db
          .select({ one: sql`1` })
          .from(collaborationLifecycleRegistration)
          .where(
            eq(
              collaborationLifecycleRegistration.roomId,
              collaborationRoom.roomId,
            ),
          ),
      ),
      ne(collaborationRoom.label, ""),
    ) ?? sql`false`
  );
}

/** Reason recorded on cleanup tasks room retention schedules. */
export const ROOM_RETENTION_CLEANUP_REASON = "collab-room-retention";

export type RoomRetentionOptions = {
  /** Grace period after an explicit end, before reclaiming room data. */
  graceMs?: number;
  /** Rooms reclaimed per run. */
  maxRooms?: number;
  /**
   * Asset objects enqueued per run. The drain that runs after this job is
   * itself bounded (`maxTasks` defaults to 500), so a run must not enqueue
   * more than the same run's drain can take — otherwise reclaimed objects sit
   * in the queue for weeks of weekly crons, recreating the producer/drain mismatch this job fixed.
   * The default leaves the drain headroom for other jobs' enqueues.
   */
  maxAssetObjects?: number;
  /**
   * Report the rooms a real run would end or reclaim, with their snapshot
   * and asset tallies, without writing anything. Reads without the room lock.
   */
  dryRun?: boolean;
};

/**
 * Reclaims only explicitly ended rooms after the grace period. Active/initializing rooms
 * never expire. Snapshot deletion and object cleanup enqueue commit together;
 * bounded room/object budgets leave remaining work for the next run.
 */
export function createRoomRetentionJob(
  options: RoomRetentionOptions = {},
): MaintenanceJob {
  const {
    graceMs = 7 * DAY_MS,
    maxRooms = 50,
    maxAssetObjects = 400,
    dryRun = false,
  } = options;
  return {
    name: "collab-room-retention",
    run: async (deps) => {
      const graceCutoff = new Date(deps.now().getTime() - graceMs);
      // Column-typed comparisons only: a Date interpolated into a raw sql``
      // fragment has no column mapping, and the postgres-js driver refuses to
      // serialize it (PGlite in tests happens to accept it).
      const endedPastGrace = and(
        or(
          eq(collaborationRoom.status, "ended"),
          eq(collaborationRoom.storageState, "ended"),
        ),
        or(
          lt(collaborationRoom.endedAt, graceCutoff),
          and(
            isNull(collaborationRoom.endedAt),
            lt(collaborationRoom.updatedAt, graceCutoff),
          ),
        ),
      );
      const holdsData = roomHoldsData();
      // Ended rooms qualify only while they still hold data; reruns are idempotent.
      const candidates = await db
        .select({ roomId: collaborationRoom.roomId })
        .from(collaborationRoom)
        .where(and(endedPastGrace, holdsData))
        .limit(maxRooms + 1);
      const truncated = candidates.length > maxRooms;

      let roomsReclaimed = 0;
      let deletedSnapshots = 0;
      let deletedSnapshotBytes = 0;
      let enqueuedObjects = 0;
      let budgetExhausted = false;
      const rooms: JobDetail[] = [];

      type ReclaimOutcome =
        | {
            kind: "reclaimed";
            /** List rows of an ended room; its name is cleared too. */
            records: number;
            snapshots: number;
            snapshotBytes: number;
            assets: number;
          }
        /** Would push the run past the object budget; left for the next run. */
        | { kind: "deferred" };

      for (const candidate of candidates.slice(0, maxRooms)) {
        if (enqueuedObjects >= maxAssetObjects) {
          budgetExhausted = true;
          break;
        }
        const now = deps.now();
        const outcome = await db.transaction(
          async (tx): Promise<ReclaimOutcome | null> => {
            // Shared order: the roomId lock before the room row.
            if (!dryRun) await lockRoomId(tx, candidate.roomId);
            const room = dryRun
              ? (
                  await tx
                    .select()
                    .from(collaborationRoom)
                    .where(eq(collaborationRoom.roomId, candidate.roomId))
                )[0]
              : await lockRoom(tx, candidate.roomId);
            // Either signal is final: Room may abandon an undelivered
            // terminal fence, leaving storageState behind its ended projection.
            const eligible =
              (room?.status === "ended" || room?.storageState === "ended") &&
              (room.endedAt ?? room.updatedAt) < graceCutoff;
            if (!eligible) return null;

            // Rooms are reclaimed whole — a half-swept room would defeat the
            // "candidates still hold data" idempotency — so the budget check
            // happens before touching anything. The run's first room may
            // exceed the budget on its own (per-room rows are bounded by the
            // per-room asset cap); refusing it would starve it
            // forever.
            const [assetTally] = await tx
              .select({ count: sql<number>`count(*)::int` })
              .from(collaborationAsset)
              .where(eq(collaborationAsset.roomId, room.roomId));
            const assetCount = assetTally?.count ?? 0;
            if (
              enqueuedObjects > 0 &&
              enqueuedObjects + assetCount > maxAssetObjects
            ) {
              return { kind: "deferred" };
            }

            if (dryRun) {
              const [snapshotTally] = await tx
                .select({
                  count: sql<number>`count(*)::int`,
                  bytes: sql<number>`coalesce(sum(${collaborationSnapshot.byteLength}), 0)::int`,
                })
                .from(collaborationSnapshot)
                .where(eq(collaborationSnapshot.roomId, room.roomId));
              const snapshotCount = snapshotTally?.count ?? 0;
              const snapshotBytes = snapshotTally?.bytes ?? 0;
              const [tally] = await tx
                .select({
                  count: sql<number>`(
                    (select count(*) from ${collaborationRoomMember} where ${collaborationRoomMember.roomId} = ${room.roomId}) +
                    (select count(*) from ${collaborationRoomInvite} where ${collaborationRoomInvite.roomId} = ${room.roomId}) +
                    (select count(*) from ${collaborationProjectionTombstone} where ${collaborationProjectionTombstone.roomId} = ${room.roomId}) +
                    (select count(*) from ${collaborationOperation} where ${collaborationOperation.roomId} = ${room.roomId}) +
                    (select count(*) from ${collaborationLifecycleRegistration} where ${collaborationLifecycleRegistration.roomId} = ${room.roomId})
                  )::int`,
                })
                .from(collaborationRoom)
                .where(eq(collaborationRoom.roomId, room.roomId));
              // A leftover name alone still makes the room reclaimable.
              const records = (tally?.count ?? 0) + (room.label === "" ? 0 : 1);
              rooms.push({
                roomId: room.roomId,
                status: room.status,
                snapshots: snapshotCount,
                snapshotBytes,
                assets: assetCount,
              });
              return {
                kind: "reclaimed",
                records,
                snapshots: snapshotCount,
                snapshotBytes,
                assets: assetCount,
              };
            }

            const snapshots = await tx
              .delete(collaborationSnapshot)
              .where(eq(collaborationSnapshot.roomId, room.roomId))
              .returning({ byteLength: collaborationSnapshot.byteLength });
            const assets = await tx
              .delete(collaborationAsset)
              .where(eq(collaborationAsset.roomId, room.roomId))
              .returning({ utFileKey: collaborationAsset.utFileKey });
            if (assets.length > 0) {
              await tx.insert(deferredFileCleanup).values(
                assets.map((asset) => ({
                  utFileKey: asset.utFileKey,
                  reason: ROOM_RETENTION_CLEANUP_REASON,
                  context: JSON.stringify({ roomId: room.roomId }),
                  attempts: 0,
                  nextAttemptAt: now,
                  status: "pending" as const,
                })),
              );
            }
            const records =
              (await purgeEndedRoomRecords(tx, room.roomId)) +
              (room.label === "" ? 0 : 1);
            return {
              kind: "reclaimed",
              records,
              snapshots: snapshots.length,
              snapshotBytes: snapshots.reduce(
                (total, row) => total + row.byteLength,
                0,
              ),
              assets: assets.length,
            };
          },
        );
        if (!outcome) continue;
        if (outcome.kind === "deferred") {
          budgetExhausted = true;
          break;
        }

        // Count only rooms with reclaimed data.
        if (outcome.snapshots > 0 || outcome.assets > 0 || outcome.records > 0)
          roomsReclaimed += 1;
        deletedSnapshots += outcome.snapshots;
        deletedSnapshotBytes += outcome.snapshotBytes;
        enqueuedObjects += outcome.assets;
      }

      const truncatedRun = truncated || budgetExhausted;
      if (dryRun) {
        return {
          dryRun: true,
          roomsReclaimable: roomsReclaimed,
          snapshotRows: deletedSnapshots,
          snapshotBytes: deletedSnapshotBytes,
          assetRows: enqueuedObjects,
          rooms,
          truncated: truncatedRun,
        };
      }
      return {
        roomsReclaimed,
        deletedSnapshots,
        deletedSnapshotBytes,
        deletedAssetRows: enqueuedObjects,
        enqueuedObjects,
        truncated: truncatedRun,
      };
    },
  };
}

export type QueueDrainOptions = {
  batchSize?: number;
  /** Tasks handled per run, successful or not. */
  maxTasks?: number;
  /** Wall-clock budget for the drain. */
  budgetMs?: number;
  /**
   * Absolute cutoff, from the route's execution envelope. The drain always
   * runs last, so however long the jobs before it took, it must stop early
   * enough for the run to report and unlock instead of being killed by the
   * platform. The earlier of this and `budgetMs` wins.
   */
  deadlineAt?: Date;
};

/**
 * Bounded queue drain. Replaces the fixed take-50: one run clears a normal
 * backlog (the historical duplicate cleanup left 262 keys waiting ~6 weekly runs), while
 * the task, batch and wall-clock caps keep it finite. Runs last so keys
 * enqueued by earlier jobs in the same run are processed immediately.
 */
export function createQueueDrainJob(
  options: QueueDrainOptions = {},
): MaintenanceJob {
  const {
    batchSize = 50,
    maxTasks = 500,
    budgetMs = 60_000,
    deadlineAt,
  } = options;
  return {
    name: "drain-cleanup-queue",
    run: async (deps) => {
      const startedAtMs = deps.now().getTime();
      const deadlineMs = Math.min(
        startedAtMs + budgetMs,
        deadlineAt?.getTime() ?? Number.POSITIVE_INFINITY,
      );
      const budgetSpent = () => deps.now().getTime() >= deadlineMs;
      let processed = 0;
      let rescheduled = 0;
      let failed = 0;
      let stillReferenced = 0;
      let exhaustedBudget = false;

      const handled = () => processed + rescheduled + failed + stillReferenced;
      outer: while (handled() < maxTasks) {
        if (budgetSpent()) {
          exhaustedBudget = true;
          break;
        }
        const remainingAllowance = maxTasks - handled();
        const tasks = await QUERIES.getDueDeferredCleanups(
          Math.min(batchSize, remainingAllowance),
          deps.now(),
        );
        if (tasks.length === 0) break;
        for (const task of tasks) {
          // Per task, not per batch: one slow storage call must not commit the
          // drain to finishing the other 49 in the batch past the deadline.
          if (budgetSpent()) {
            exhaustedBudget = true;
            break outer;
          }
          try {
            // Recheck both orphan guesses and legacy rollback tasks that
            // accepted client keys without proving ownership.
            if (
              (task.reason === STORAGE_ORPHAN_REASON ||
                task.reason === "scene-save-aborted") &&
              (
                await referencedStorageKeys(db, [task.utFileKey], {
                  forQueueTask: task.id,
                })
              ).size > 0
            ) {
              await QUERIES.markDeferredCleanupDone(task.id);
              stillReferenced += 1;
              continue;
            }
            await deps.deleteStorageFile(task.utFileKey);
            await QUERIES.markDeferredCleanupDone(task.id);
            processed += 1;
          } catch (error) {
            const attempts = task.attempts ?? 0;
            if (attempts >= 5) {
              await QUERIES.markDeferredCleanupFailed(task.id, String(error));
              console.error(
                JSON.stringify({
                  event: "cleanup.deferred_failed",
                  key: task.utFileKey,
                  reason: task.reason,
                  lastError: String(error),
                }),
              );
              failed += 1;
            } else {
              await QUERIES.rescheduleDeferredCleanup(
                task.id,
                attempts,
                String(error),
              );
              rescheduled += 1;
            }
          }
        }
      }

      // What a capped run leaves behind must be visible, not silent.
      const remaining = await QUERIES.countDueDeferredCleanups(deps.now());
      return {
        processed,
        rescheduled,
        failed,
        stillReferenced,
        remaining,
        exhaustedBudget,
      };
    },
  };
}

export type UserPurgeParams = {
  /** The owner to keep, from `CLEANUP_OWNER_EMAIL`. */
  keepOwnerEmail: string;
  /**
   * The caller's confirmation: must restate the owner email exactly. This is
   * the second factor beyond `CRON_SECRET` — the routine cron never sends it,
   * so a scheduled run can never delete users.
   */
  confirmKeepOwnerEmail: string;
  /** Report what would be deleted without writing. */
  dryRun: boolean;
};

/**
 * Single-tenant data reset, not routine maintenance: deletes every user except
 * the owner, per account, with a per-account report. Runs only when the
 * request explicitly asks for it and repeats the owner email as confirmation.
 */
export function createUserPurgeJob(params: UserPurgeParams): MaintenanceJob {
  return {
    name: "purge-non-owner-users",
    run: async (_deps) => {
      if (params.confirmKeepOwnerEmail !== params.keepOwnerEmail) {
        throw new Error(
          "confirmation-mismatch: confirmKeepOwnerEmail does not match CLEANUP_OWNER_EMAIL",
        );
      }

      const candidates = await db
        .select({ id: user.id, email: user.email })
        .from(user)
        .where(ne(user.email, params.keepOwnerEmail));

      const accounts: JobDetail[] = [];
      let failedAccounts = 0;

      // Per candidate, an account either fully reports or fully records its
      // own failure — one broken account must not discard the report of the
      // accounts already purged before it.
      for (const candidate of candidates) {
        const account: JobDetail = {
          userId: candidate.id,
          email: candidate.email,
        };
        accounts.push(account);
        try {
          const sceneIds = await QUERIES.getSceneIdsByUserIds([candidate.id]);
          account.scenes = sceneIds.length;

          if (params.dryRun) {
            const keys = await collectUserStorageKeys(db, candidate.id);
            account.storageObjects = keys.size;
            account.status = "dry-run";
            continue;
          }

          const retired = await retireAccount({ db, userId: candidate.id });
          account.operationId = retired.operationId ?? null;
          account.status =
            retired.enforcement === "enforced" ? "deleted" : "pending";
        } catch (error) {
          account.status = "failed";
          account.error = String(error);
          failedAccounts += 1;
        }
      }

      const detail: JobDetail = {
        dryRun: params.dryRun,
        users: accounts.length,
        accounts,
      };
      if (failedAccounts > 0) {
        throw new MaintenanceJobError(
          `user purge failed for ${failedAccounts} account(s)`,
          detail,
        );
      }
      return detail;
    },
  };
}

/**
 * The job set a scheduled run executes. Deliberately excludes the user purge;
 * enqueue-capable jobs come before the drain.
 */
export function routineMaintenanceJobs(
  options: { drainDeadlineAt?: Date } = {},
): MaintenanceJob[] {
  return [
    // Backstopped by the same absolute deadline as the drain: its own caps
    // are the working bound, the deadline only stops a pathological backlog
    // from letting the run be killed mid-flight.
    createExpiredSharedScenesJob({ deadlineAt: options.drainDeadlineAt }),
    createUnreferencedAssetGcJob(),
    createRoomRetentionJob(),
    expiredSessionsJob,
    expiredVerificationsJob,
    purgeFinishedQueueRowsJob,
    recordRetentionJob,
    // Sized to the producers' bounded aggregate per-run maximum — ~500 from
    // expired shared scenes (plus its permitted first-scene overshoot), 500
    // from the asset GC, and 512 from room retention's permitted first-room
    // overshoot — with headroom for failure enqueues and backlog, so the
    // task cap alone can never leave a same-run enqueue undrained. The
    // wall-clock budget makes the cap reachable — the default 60s covers
    // nowhere near this many storage round trips — and `deadlineAt` keeps
    // the drain inside the route's execution envelope no matter how long
    // the jobs before it took; whatever gets cut off is reported in
    // `remaining` and picked up next run.
    createQueueDrainJob({
      maxTasks: 1800,
      budgetMs: 180_000,
      deadlineAt: options.drainDeadlineAt,
    }),
  ];
}
