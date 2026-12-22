// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SaveSceneResult } from "@/server/actions";

import { APP_ERROR } from "@/lib/errors";
import {
  mocks,
  mountProbe,
  unmountProbe,
  upload,
} from "../support/cloud-upload-harness";

/** Asset-side work only: what gets prepared, and how uploads are scheduled. */

const fileIds = (count: number) =>
  Array.from({ length: count }, (_, i) => `file-${i + 1}`);

const prepareFiles = (ids: string[]) =>
  mocks.prepareSceneDataForExport.mockResolvedValue({
    compressedSceneData: new Uint8Array([1]),
    compressedFilesData: ids.map((id, i) => ({
      id,
      buffer: new Uint8Array([i]),
    })),
    encryptionKey: null,
  });

const skipFileIdsPassed = () =>
  (
    mocks.prepareSceneDataForExport.mock.calls[0]?.[3] as {
      skipFileIds: ReadonlySet<string>;
    }
  ).skipFileIds;

const uploadedIds = () =>
  mocks.startAssetUpload.mock.calls.map(
    ([, input]) => (input as { excalidrawFileId: string }).excalidrawFileId,
  );

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  Object.assign(mocks.session, {
    currentSceneId: "scene-1",
    currentWorkspaceId: "ws-1",
    lastSyncedRevision: 3,
  });
  // Two placed images: only referenced files are candidates for upload.
  mocks.getCurrentSceneSnapshot.mockReturnValue({
    elements: ["file-1", "file-2"].map((fileId) => ({
      id: fileId,
      type: "image",
      fileId,
    })),
    appState: { name: "Scene" },
    files: { "file-1": {}, "file-2": {} },
  });
  mocks.readSceneAssetFileIds.mockResolvedValue({ ok: true, fileIds: [] });
  prepareFiles(["file-1", "file-2"]);
  mocks.startAssetUpload.mockImplementation(
    (_files: File[], input: { excalidrawFileId: string }) =>
      Promise.resolve([{ key: `key-${input.excalidrawFileId}` }]),
  );
  mocks.exportSceneThumbnail.mockResolvedValue(new Blob(["png"]));
  mocks.startThumbnailUpload.mockResolvedValue([{ key: "thumb" }]);
  mocks.saveScene.mockResolvedValue({
    ok: true,
    data: { id: "scene-1", revision: 4, updatedAt: "", isPublished: false },
  } satisfies SaveSceneResult);
  mocks.createSceneDraft.mockResolvedValue({
    ok: true,
    data: { id: "scene-new", revision: 0, updatedAt: "" },
  });
  mocks.cleanupSceneAssetUploads.mockResolvedValue({ success: true });
  mocks.deleteScene.mockResolvedValue(undefined);

  mountProbe();
});

afterEach(unmountProbe);

describe("useCloudUpload asset preparation", () => {
  it("reads the stored ids first so stored files are never compressed", async () => {
    mocks.readSceneAssetFileIds.mockResolvedValue({
      ok: true,
      fileIds: ["file-1"],
    });
    prepareFiles(["file-2"]);

    await expect(upload()).resolves.toBe(true);

    expect(mocks.readSceneAssetFileIds).toHaveBeenCalledWith({
      sceneId: "scene-1",
    });
    expect(
      mocks.readSceneAssetFileIds.mock.invocationCallOrder[0],
    ).toBeLessThan(
      mocks.prepareSceneDataForExport.mock.invocationCallOrder[0]!,
    );
    expect(skipFileIdsPassed()).toEqual(new Set(["file-1"]));
    expect(uploadedIds()).toEqual(["file-2"]);
    expect(mocks.prepareSceneFilesForExport).not.toHaveBeenCalled();
  });

  it("prepares every file for a new scene without asking what it stores", async () => {
    await expect(upload({ mode: "create" })).resolves.toBe(true);
    expect(mocks.readSceneAssetFileIds).not.toHaveBeenCalled();
    expect(skipFileIdsPassed()).toEqual(new Set());
    expect(uploadedIds().sort()).toEqual(["file-1", "file-2"]);
  });

  it("falls back to preparing every file when the stored ids cannot be read", async () => {
    mocks.readSceneAssetFileIds.mockRejectedValue(new Error("db down"));
    await expect(upload()).resolves.toBe(true);
    expect(skipFileIdsPassed()).toEqual(new Set());
    expect(uploadedIds().sort()).toEqual(["file-1", "file-2"]);
  });

  it("does not compress or retry when the server reports an id the scene cannot supply", async () => {
    mocks.readSceneAssetFileIds.mockResolvedValue({
      ok: true,
      fileIds: ["file-1"],
    });
    prepareFiles(["file-2"]);
    mocks.saveScene.mockResolvedValue({
      ok: false,
      error: APP_ERROR.SCENE_ASSETS_MISSING,
      missingFileIds: ["file-unknown"],
    });

    await expect(upload()).resolves.toBe(false);
    expect(mocks.prepareSceneFilesForExport).not.toHaveBeenCalled();
    expect(mocks.saveScene).toHaveBeenCalledTimes(1);
    expect(mocks.cleanupSceneAssetUploads).toHaveBeenCalledWith({
      sceneId: "scene-1",
      fileKeys: ["key-file-2"],
    });
    expect(mocks.session.markCurrentSceneDirty).toHaveBeenCalledTimes(1);
  });
});

describe("useCloudUpload asset upload scheduling", () => {
  it("keeps at most four uploads in flight and uploads every file once", async () => {
    const ids = fileIds(10);
    prepareFiles(ids);
    let inFlight = 0;
    let peak = 0;
    mocks.startAssetUpload.mockImplementation(
      async (_files: File[], input: { excalidrawFileId: string }) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 2));
        inFlight -= 1;
        return [{ key: `key-${input.excalidrawFileId}` }];
      },
    );

    await expect(upload()).resolves.toBe(true);

    expect(peak).toBe(4);
    expect([...uploadedIds()].sort()).toEqual([...ids].sort());
    expect(mocks.saveScene).toHaveBeenCalledTimes(1);
  });

  it("stops starting queued uploads after a failure and cleans up the ones that landed", async () => {
    prepareFiles(fileIds(10));
    let release!: () => void;
    const failed = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocks.startAssetUpload.mockImplementation(
      async (_files: File[], input: { excalidrawFileId: string }) => {
        if (input.excalidrawFileId === "file-1") {
          release();
          throw new Error("upload refused");
        }
        await failed;
        return [{ key: `key-${input.excalidrawFileId}` }];
      },
    );

    await expect(upload()).resolves.toBe(false);

    // Only the first window ran; files 5–10 were never sent. Start order
    // within the window depends on hashing, so compare it unordered.
    expect([...uploadedIds()].sort()).toEqual([
      "file-1",
      "file-2",
      "file-3",
      "file-4",
    ]);
    expect(mocks.saveScene).not.toHaveBeenCalled();
    expect(mocks.cleanupSceneAssetUploads).toHaveBeenCalledTimes(1);
    const { fileKeys } = mocks.cleanupSceneAssetUploads.mock.calls[0]?.[0] as {
      fileKeys: string[];
    };
    expect([...fileKeys].sort()).toEqual([
      "key-file-2",
      "key-file-3",
      "key-file-4",
    ]);
    expect(mocks.session.markCurrentSceneDirty).toHaveBeenCalledTimes(1);
  });
});
