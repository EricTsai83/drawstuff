import type {
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
} from "@drawstuff/excalidraw-adapter/types";
import type {
  AppState,
  BinaryFiles,
  FileId,
} from "@drawstuff/excalidraw-adapter/types";
import { generateEncryptionKey } from "./encryption";
import { compressData } from "./encode";
import { FILE_UPLOAD_MAX_BYTES } from "@/config/app-constants";
import {
  extractImageFiles,
  processFilesForUpload,
  type ProcessedFile,
} from "./file-processor";
import {
  createOwnedSceneDocumentV4,
  createReadonlyShareDocumentV4,
  serializeDrawstuffDocumentV4,
} from "@drawstuff/excalidraw-adapter/codec";
import type { ExcalidrawStorageProfile } from "@drawstuff/excalidraw-adapter/codec";

type BackendSceneStorageProfile = Extract<
  ExcalidrawStorageProfile,
  "owned-scene" | "readonly-share"
>;

// 準備場景數據用於導出
export async function prepareSceneDataForExport(
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  files: BinaryFiles,
  options?: {
    encrypt?: boolean;
    profile?: BackendSceneStorageProfile;
    /**
     * Image files the destination already stores. They stay in the scene
     * document but are not compressed for upload.
     */
    skipFileIds?: ReadonlySet<string>;
  },
) {
  const shouldEncrypt = options?.encrypt ?? true;
  const profile = options?.profile ?? "owned-scene";
  const skipFileIds = options?.skipFileIds;

  const encryptionKey = shouldEncrypt
    ? await generateEncryptionKey("string")
    : null;

  // 場景資料：壓縮，視需要加密
  const compressedSceneData = await compressData(
    new TextEncoder().encode(
      serializeSceneData(elements, appState, files, profile),
    ),
    { encryptionKey },
  );

  // 檔案資料：永遠壓縮，根據選項加/不加密
  const compressedFilesData = await prepareSceneFilesForExport(
    elements,
    files,
    {
      encryptionKey,
      include: skipFileIds ? (id) => !skipFileIds.has(id) : undefined,
    },
  );

  return {
    compressedSceneData,
    compressedFilesData,
    /** `null` when `options.encrypt` is false. */
    encryptionKey,
  } as const;
}

/**
 * Compresses (and optionally encrypts) the image files that non-deleted
 * elements reference, limited to the ids `include` accepts.
 */
export async function prepareSceneFilesForExport(
  elements: readonly ExcalidrawElement[],
  files: BinaryFiles,
  options: {
    encryptionKey: string | null;
    include?: (id: FileId) => boolean;
  },
): Promise<ProcessedFile[]> {
  const imageFilesMap = extractImageFiles(
    elements.filter(
      (element): element is NonDeletedExcalidrawElement => !element.isDeleted,
    ),
    files,
  );
  const { include } = options;
  if (include) {
    for (const id of imageFilesMap.keys()) {
      if (!include(id)) imageFilesMap.delete(id);
    }
  }
  return await processFilesForUpload({
    files: imageFilesMap,
    encryptionKey: options.encryptionKey,
    maxBytes: FILE_UPLOAD_MAX_BYTES,
  });
}

export function serializeSceneData(
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  files: BinaryFiles = {},
  profile: BackendSceneStorageProfile = "owned-scene",
): string {
  const createDocument =
    profile === "readonly-share"
      ? createReadonlyShareDocumentV4
      : createOwnedSceneDocumentV4;
  return serializeDrawstuffDocumentV4(
    createDocument({
      elements,
      appState,
      files,
      name: appState.name ?? undefined,
    }),
  );
}
