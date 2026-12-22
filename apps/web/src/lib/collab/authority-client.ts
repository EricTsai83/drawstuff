import { TRPCClientError } from "@trpc/client";
import {
  AUTHORITY_LIMITS,
  authorityStateSchema,
  managementResultSchema,
  type AuthorityRequest,
} from "@drawstuff/collaboration/authority";
import type { RoomId } from "@drawstuff/collaboration/protocol";

import { pendingRoomInvite, clearRoomInvite } from "./room-link";

export type AuthorityApi = {
  execute: (request: AuthorityRequest) => Promise<unknown>;
  identity: (input: { roomId: RoomId }) => Promise<{
    proof: string;
    expiresAt: number;
    relayUrl: string;
  }>;
};
export class AuthorityRoomError extends Error {
  constructor(
    readonly code:
      | "initializing"
      | "ended"
      | "pending"
      | "cancelled"
      | "expired-operation"
      | "attachments-required",
  ) {
    super(`Collaboration operation is not complete: ${code}`);
  }
}
export const authorityEnvelope = (roomId: RoomId) => ({
  v: 1 as const,
  roomId,
  operationId: crypto.randomUUID(),
  deadline: Date.now() + AUTHORITY_LIMITS.operationTtlMs,
});

export async function readAuthorityState(
  api: Pick<AuthorityApi, "execute">,
  roomId: RoomId,
) {
  const state = authorityStateSchema.parse(
    await api.execute({ ...authorityEnvelope(roomId), action: "get-state" }),
  );
  if (state.roomId !== roomId) throw new Error("authority-room-mismatch");
  return state;
}

/** Display metadata never becomes a role-bearing token: the socket grants its current Room role. */
export function createAuthorityRoomBackend(api: AuthorityApi) {
  const readReadyRoom = async (roomId: RoomId) => {
    const state = await readAuthorityState(api, roomId);
    if (state.state !== "ready") throw new AuthorityRoomError(state.state);
    return {
      roomId,
      sceneId: state.sceneId,
      role: state.role,
      label: state.label,
    };
  };
  const getRoom = async ({ roomId }: { roomId: RoomId }) => {
    const inviteToken = pendingRoomInvite(roomId);
    if (inviteToken) {
      // Redeem before metadata, snapshot or socket access. Reconnects use
      // ordinary membership and never replay the invitation.
      await createAuthorityOperation(api, {
        ...authorityEnvelope(roomId),
        action: "join",
        inviteToken,
      })();
      clearRoomInvite(roomId, inviteToken);
    }
    return readReadyRoom(roomId);
  };
  return {
    getRoom,
    async joinRoom(input: {
      roomId: RoomId;
      initialRoom?: Awaited<ReturnType<typeof getRoom>>;
    }) {
      // Bootstrap just read this state. Reconnects always ask Room again.
      const state =
        input.initialRoom?.roomId === input.roomId
          ? input.initialRoom
          : await readReadyRoom(input.roomId);
      const room = {
        roomId: state.roomId,
        sceneId: state.sceneId,
        role: state.role,
      };
      const identity = await api.identity({ roomId: input.roomId });
      return { ...room, token: identity.proof, relayUrl: identity.relayUrl };
    },
  };
}

type Mutation = Exclude<
  AuthorityRequest,
  { action: "get-state" | "get-management" | "query" }
>;
/** One immutable management intent, retained across unknown outcomes and UI retries. */
export function createAuthorityOperation(
  api: Pick<AuthorityApi, "execute">,
  request: Mutation,
) {
  const intent = structuredClone(request);
  let attempted = false;
  // The confirmed receipt's projection flag: whether "My rooms" may still lag.
  let confirmed: { projectionPending: boolean } | undefined;
  return async (): Promise<{ projectionPending: boolean }> => {
    if (confirmed) return confirmed;
    let result: unknown;
    if (attempted) {
      try {
        result = await api.execute({
          ...authorityEnvelope(intent.roomId),
          action: "query",
          operationId: intent.operationId,
        });
      } catch (error) {
        if (
          !(error instanceof TRPCClientError) ||
          (error.data as { code?: unknown } | undefined)?.code !== "NOT_FOUND"
        )
          throw error;
      }
    }
    if (result === undefined) {
      if (intent.deadline <= Date.now())
        throw new AuthorityRoomError("expired-operation");
      attempted = true;
      result = await api.execute(intent);
    }
    const receipt = managementResultSchema.parse(result);
    if (receipt.operationId !== intent.operationId)
      throw new Error("authority-operation-mismatch");
    if (receipt.status !== "enforced")
      throw new AuthorityRoomError(receipt.status);
    confirmed = { projectionPending: receipt.projectionPending };
    return confirmed;
  };
}

const SETTLE_FIRST_DELAY_MS = 250;
const SETTLE_MAX_DELAY_MS = 2_000;

/**
 * Re-run one operation while Room reports it pending, for up to `withinMs`.
 * Each re-run only queries the retained intent, so nothing is sent twice.
 */
export async function settleAuthorityOperation(
  run: ReturnType<typeof createAuthorityOperation>,
  withinMs: number,
): Promise<{ projectionPending: boolean }> {
  const deadline = Date.now() + withinMs;
  for (let delay = SETTLE_FIRST_DELAY_MS; ;) {
    try {
      return await run();
    } catch (error) {
      const remaining = deadline - Date.now();
      if (
        !(error instanceof AuthorityRoomError && error.code === "pending") ||
        remaining <= 0
      )
        throw error;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(delay, remaining)),
      );
      delay = Math.min(delay * 2, SETTLE_MAX_DELAY_MS);
    }
  }
}
