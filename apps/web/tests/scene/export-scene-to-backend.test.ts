// @vitest-environment jsdom
import type {
  BinaryFileData,
  BinaryFiles,
  DataURL,
  ExcalidrawElement,
  FileId,
} from "@drawstuff/excalidraw-adapter/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { decompressData } from "@/lib/encode";
import {
  prepareSceneDataForExport,
  prepareSceneFilesForExport,
} from "@/lib/export-scene-to-backend";

const binaryFile = (id: string): BinaryFileData => ({
  id: id as FileId,
  mimeType: "image/png",
  dataURL: `data:image/png;base64,${id}` as DataURL,
  created: 1,
});

const image = (id: string, fileId: string): ExcalidrawElement =>
  ({
    id,
    type: "image",
    fileId,
    status: "saved",
    isDeleted: false,
  }) as unknown as ExcalidrawElement;

const elements = [image("a", "file-a"), image("b", "file-b")];
const files: BinaryFiles = {
  "file-a": binaryFile("file-a"),
  "file-b": binaryFile("file-b"),
};

const decodeScene = async (bytes: Uint8Array) =>
  new TextDecoder().decode(
    (await decompressData(bytes, { decryptionKey: "" })).data,
  );

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(1_710_000_000_000);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("prepareSceneDataForExport skipFileIds", () => {
  it("compresses only files the destination lacks but keeps the full document", async () => {
    const full = await prepareSceneDataForExport(elements, {}, files, {
      encrypt: false,
    });
    const skipped = await prepareSceneDataForExport(elements, {}, files, {
      encrypt: false,
      skipFileIds: new Set(["file-a"]),
    });

    expect(full.compressedFilesData.map((f) => f.id)).toEqual([
      "file-a",
      "file-b",
    ]);
    expect(skipped.compressedFilesData.map((f) => f.id)).toEqual(["file-b"]);
    // The stored document (and its file manifest) must not lose skipped files.
    const document = await decodeScene(skipped.compressedSceneData);
    expect(document).toBe(await decodeScene(full.compressedSceneData));
    expect(document).toContain("file-a");
  });
});

describe("prepareSceneFilesForExport", () => {
  it("compresses only the files `include` accepts", async () => {
    const include = vi.fn((id: string) => id === "file-b");
    const processed = await prepareSceneFilesForExport(elements, files, {
      encryptionKey: null,
      include,
    });
    expect(processed.map((f) => f.id)).toEqual(["file-b"]);
    expect(include).toHaveBeenCalledTimes(2);
  });
});
