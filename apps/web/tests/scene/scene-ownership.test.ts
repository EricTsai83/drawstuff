// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { openTestDatabase } from "../support/pglite-db";
import { testCaller } from "../support/trpc-caller";

const testDb = openTestDatabase();

const OWNER = "owner";
const INTRUDER = "intruder";

const callerFor = (userId: string) => testCaller(testDb, userId);

let sceneId: string;

beforeEach(async () => {
  await testDb.delete(schema.scene);
  await testDb.delete(schema.user);
  await testDb.insert(schema.user).values([
    { id: OWNER, name: "Owner", email: "owner@example.com" },
    { id: INTRUDER, name: "Intruder", email: "intruder@example.com" },
  ]);
  const [row] = await testDb
    .insert(schema.scene)
    .values({ userId: OWNER, name: "Mine", sceneData: "stub" })
    .returning({ id: schema.scene.id });
  if (!row) throw new Error("scene insert failed");
  sceneId = row.id;
});

async function sceneRow() {
  const [row] = await testDb
    .select({ name: schema.scene.name, isArchived: schema.scene.isArchived })
    .from(schema.scene)
    .where(eq(schema.scene.id, sceneId));
  return row;
}

describe("scene router ownership predicates", () => {
  // 非擁有者看到的錯誤與「不存在」相同：ownership 是 WHERE 子句的一部分，
  // 所以既不會改到別人的列，也不會揭露該 scene 是否存在。
  it("refuses to rename another user's scene", async () => {
    await expect(
      callerFor(INTRUDER).scene.renameScene({
        id: sceneId,
        name: "Stolen",
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await sceneRow()).toMatchObject({ name: "Mine" });

    await expect(
      callerFor(OWNER).scene.renameScene({
        id: sceneId,
        name: "Renamed",
        expectedRevision: 1,
      }),
    ).resolves.toMatchObject({ id: sceneId });
  });

  it("rejects a rename based on a stale revision without advancing the canvas", async () => {
    await testDb
      .update(schema.scene)
      .set({ revision: 2 })
      .where(eq(schema.scene.id, sceneId));
    await expect(
      callerFor(OWNER).scene.renameScene({
        id: sceneId,
        name: "Stale",
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await sceneRow()).toMatchObject({ name: "Mine" });
    await expect(
      callerFor(OWNER).scene.renameScene({
        id: sceneId,
        name: "Fresh",
        expectedRevision: 2,
      }),
    ).resolves.toEqual({ id: sceneId, revision: 3 });
  });

  it("refuses to archive another user's scene", async () => {
    await expect(
      callerFor(INTRUDER).scene.archive({ id: sceneId, expectedRevision: 1 }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await sceneRow()).toMatchObject({ isArchived: false });

    await expect(
      callerFor(OWNER).scene.archive({ id: sceneId, expectedRevision: 1 }),
    ).resolves.toMatchObject({ id: sceneId });
  });
});
