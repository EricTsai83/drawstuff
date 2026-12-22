"use client";

import { useCallback, useRef, useState } from "react";
import type { ExcalidrawImperativeAPI } from "@drawstuff/excalidraw-adapter/types";
import type { UploadStatus } from "@/components/excalidraw/cloud-upload-presentation";
import { api } from "@/trpc/react";
import {
  cleanupSceneAssetUploadsAction,
  createSceneDraftAction,
  readSceneAssetFileIdsAction,
  saveSceneAction,
} from "@/server/actions";
import { stringToBase64, toByteString } from "@/lib/encode";
import { normalizeToArrayBuffer } from "@/lib/array-buffer";
import {
  cleanUnusedFiles,
  saveToLocalStorage,
  getCurrentSceneSnapshot,
  exportSceneThumbnail,
} from "@/lib/excalidraw";
import {
  prepareSceneDataForExport,
  prepareSceneFilesForExport,
} from "@/lib/export-scene-to-backend";
import {
  clearLocalSceneContent,
  matchesStoredScene,
} from "@/data/local-storage";
import { withRequestDeadline } from "@/lib/request-deadline";
import { createTransferGate } from "@/lib/collab/bounded-containers";
import { useUploadThing } from "@/lib/uploadthing";
import { renderPublishedArtifacts } from "@/lib/render-published-artifacts";
import { usePublishedArtifactUpload } from "@/hooks/use-published-artifacts";
import { useSceneSession } from "@/hooks/scene-session-context";
import { toast } from "sonner";
import { useAppI18n } from "@/hooks/use-app-i18n";
import { APP_ERROR } from "@/lib/errors";
import { getEditorStorageMode } from "@/lib/editor-storage-mode";
import {
  updatePreservedPersonalDraft,
  preservedSourceScene,
} from "@/lib/collab/personal-draft";
import { collectReferencedFileIds } from "@drawstuff/excalidraw-adapter/codec";
import { getSceneMetaBySceneId } from "@/lib/import-data-from-db";
import {
  captureSceneContent,
  hasSceneContentChanged,
} from "@/lib/scene-content";
import { sha256Hex } from "@/lib/sha256";

const MAX_CONCURRENT_ASSET_UPLOADS = 4;
const PREVIEW_TIMEOUT_MS = 30_000;

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type SceneConflictInfo = {
  roomSource?: boolean;
  sceneId: string;
  remoteRevision?: number;
};

function getUploadedFileKey(uploaded: unknown): string | undefined {
  if (typeof uploaded !== "object" || uploaded === null) {
    return undefined;
  }

  const item = uploaded as {
    key?: unknown;
    serverData?: { fileKey?: unknown };
  };
  const serverFileKey = item.serverData?.fileKey;
  if (typeof serverFileKey === "string" && serverFileKey.length > 0) {
    return serverFileKey;
  }
  return typeof item.key === "string" && item.key.length > 0
    ? item.key
    : undefined;
}

function assertSingleUploadResult(
  uploadResult: unknown,
  label: string,
): string {
  if (!Array.isArray(uploadResult) || uploadResult.length !== 1) {
    throw new Error(`${label} upload did not return exactly one file`);
  }

  const fileKey = getUploadedFileKey(uploadResult[0]);
  if (!fileKey) {
    throw new Error(`${label} upload did not return a file key`);
  }

  return fileKey;
}

export function useCloudUpload(
  onSceneNotFoundError: () => void,
  excalidrawAPI?: ExcalidrawImperativeAPI | null,
) {
  const [status, setStatus] = useState<UploadStatus>("idle");
  const [lastConflict, setLastConflict] = useState<SceneConflictInfo | null>(
    null,
  );
  const {
    currentSceneId,
    syncCurrentScene,
    clearCurrentScene,
    markCurrentSceneDirty,
    getCanvasSaveGeneration,
    getCurrentSceneIdentity,
  } = useSceneSession();
  const utils = api.useUtils();
  const { t } = useAppI18n();
  // 只解構 startUpload：useUploadThing 回傳物件每次 render 都是新的，
  // 只有 startUpload 是穩定 identity，放進 deps 才不會讓 callback 每次重建
  const { startUpload: startAssetUpload } = useUploadThing(
    "sceneAssetUploader",
    {
      onUploadError: () => {
        setStatus("error");
      },
      onUploadBegin: () => {
        setStatus("uploading");
      },
    },
  );
  const { startUpload: startThumbnailUpload } = useUploadThing(
    "sceneThumbnailUploader",
  );
  const uploadPublishedArtifacts = usePublishedArtifactUpload();
  const { mutateAsync: setPublishedArtifactsAsync } =
    api.scene.setPublishedArtifacts.useMutation();
  const { mutateAsync: deleteSceneAsync } = api.scene.deleteScene.useMutation();

  type UploadOptions = {
    existingSceneId?: string;
    name?: string;
    description?: string;
    categories?: string[];
    workspaceId?: string;
    suppressSuccessToast?: boolean;
    // 指定上傳模式：
    // - "create": 強制建立新場景（忽略 existingSceneId 與 currentSceneId）
    // - "update": 更新既有場景（若未提供 existingSceneId，會回退到目前 context 的 sceneId）
    // 若未指定，將自動依據 existingSceneId 或目前 context 決定行為（向下相容）
    mode?: "create" | "update";
    roomAction?: "copy" | "source";
  };

  const uploadInFlightRef = useRef(false);
  const uploadSceneToCloud = useCallback(
    async (options?: UploadOptions): Promise<boolean> => {
      if (uploadInFlightRef.current) return false;
      const detached = getEditorStorageMode() === "room";
      // Require an explicit room destination. No legacy automatic update path
      // may attach room edits to the source scene or a just-created copy.
      if (detached && !options?.roomAction) {
        onSceneNotFoundError();
        return false;
      }
      const {
        id: capturedSceneId,
        workspaceId: capturedWorkspaceId,
        revision: localRevision,
      } = getCurrentSceneIdentity();
      const capturedGeneration = getCanvasSaveGeneration();
      const stillOnPersonalCanvas = () =>
        !detached &&
        getEditorStorageMode() === "personal" &&
        getCanvasSaveGeneration() === capturedGeneration &&
        getCurrentSceneIdentity().id === capturedSceneId;
      const capturedRevision =
        detached && options?.roomAction === "source"
          ? preservedSourceScene()?.revision
          : localRevision;
      uploadInFlightRef.current = true;
      setStatus("uploading");
      setLastConflict(null);

      try {
        const scene = getCurrentSceneSnapshot(excalidrawAPI);
        if (!scene) {
          setStatus("error");
          toast.error(t("app.cloudUpload.toast.error.sceneData"));
          return false;
        }

        const captured = structuredClone(scene);
        const capturedContent = captureSceneContent(captured);
        const elements = captured.elements;
        const appState = captured.appState;
        const referencedIds = collectReferencedFileIds(elements);
        const files = Object.fromEntries(
          referencedIds.flatMap((id) =>
            captured.files[id] ? [[id, captured.files[id]]] : [],
          ),
        );
        if (collectReferencedFileIds(elements).some((id) => !files[id])) {
          setStatus("error");
          toast.error(t("app.cloudUpload.toast.error.sceneData"));
          return false;
        }

        // 準備資料（場景 JSON 與檔案皆壓縮；不加密）並存 DB
        try {
          const safeNameFromState =
            (appState.name ?? t("labels.untitled")).trim() ||
            t("labels.untitled");

          // 依據 mode 推導有效的 sceneId 與行為
          const mode = detached
            ? options?.roomAction === "source"
              ? "update"
              : "create"
            : options?.mode;
          let effectiveSceneId: string | undefined;
          if (mode === "create") {
            // 明確要求建立，不帶 id
            effectiveSceneId = undefined;
          } else if (mode === "update") {
            // 明確要求更新，若未提供則回退到 context 的 sceneId
            effectiveSceneId = options?.existingSceneId ?? capturedSceneId;
            if (!effectiveSceneId) {
              setStatus("error");
              toast.error(t("app.cloudUpload.toast.error.noSceneToUpdate"));
              return false;
            }
          } else {
            // 未指定 mode：向下相容，依 existingSceneId 或 context 判斷
            effectiveSceneId = options?.existingSceneId ?? capturedSceneId;
          }

          // A missing base revision cannot be reconstructed from today's
          // server version. Offer the same choices as any other conflict.
          if (
            effectiveSceneId !== undefined &&
            capturedRevision === undefined
          ) {
            const remote = detached
              ? null
              : await getSceneMetaBySceneId(effectiveSceneId);
            if (remote?.revision !== undefined) {
              if (stillOnPersonalCanvas()) {
                setLastConflict({
                  sceneId: effectiveSceneId,
                  remoteRevision: remote.revision,
                });
              }
              setStatus("idle");
            } else {
              setStatus("error");
              toast.error(t("toast.scene.versionCheckFailed"));
            }
            return false;
          }

          // 優先使用呼叫端顯式傳入的 workspaceId（例如首次上傳 Dialog），
          // 其次使用 session 記錄的場景所屬 workspaceId
          const effectiveWorkspaceId =
            options?.workspaceId ?? capturedWorkspaceId;
          if (!effectiveWorkspaceId) {
            setStatus("error");
            toast.error(t("toast.workspace.required"));
            return false;
          }

          // 只準備這個場景還沒有的資產：既有場景先取一次已存的 file id 集合，
          // 同一張圖重複存檔就不再壓縮、雜湊、上傳，也不會產生「上傳 → 伺服器
          // 以身份衝突拒絕 → 刪除剛上傳的物件」的往返。場景文件仍完整列出所有
          // 檔案。查詢失敗就退回全部準備——伺服器端的身份唯一性仍把重複當重試
          // 拒絕，只是多花流量。
          let storedFileIds = new Set<string>();
          if (effectiveSceneId !== undefined && Object.keys(files).length > 0) {
            try {
              const assetState = await readSceneAssetFileIdsAction({
                sceneId: effectiveSceneId,
              });
              if (assetState.ok) {
                storedFileIds = new Set(assetState.fileIds);
              }
            } catch (stateErr) {
              console.error("Failed to read stored scene assets:", stateErr);
            }
          }

          // 利用與 export 相同的序列化流程，但不加密
          const prepared = await prepareSceneDataForExport(
            elements,
            appState,
            files,
            {
              encrypt: false,
              profile: "owned-scene",
              skipFileIds: storedFileIds,
            },
          );
          const base64Data = stringToBase64(
            toByteString(prepared.compressedSceneData),
            true,
          );

          // 上傳壓縮檔案（不加密），與 sceneId 關聯。Excalidraw file id 隨上傳
          // input 顯式帶出，不再藏在檔名裡——檔名不是身份。
          type AssetUpload = { file: File; excalidrawFileId: string };
          const toAssetUploads = (
            processed: typeof prepared.compressedFilesData,
          ): AssetUpload[] =>
            processed.map((f) => ({
              file: new File([normalizeToArrayBuffer(f.buffer)], "asset", {
                type: "application/octet-stream",
              }),
              excalidrawFileId: f.id,
            }));
          const filesToUpload = toAssetUploads(prepared.compressedFilesData);

          const sceneName = options?.name ?? safeNameFromState;
          const createdNewScene = effectiveSceneId === undefined;
          let targetSceneId = effectiveSceneId;
          let expectedRevision = capturedRevision;

          if (!targetSceneId) {
            const draftResult = await createSceneDraftAction({
              name: sceneName,
              description: options?.description ?? "",
              workspaceId: effectiveWorkspaceId,
            });

            if (!draftResult.ok) {
              throw new Error(draftResult.message ?? draftResult.error);
            }

            targetSceneId = draftResult.data.id;
            expectedRevision = draftResult.data.revision;
          }

          if (!targetSceneId || expectedRevision === undefined) {
            throw new Error("Unable to prepare scene upload target");
          }
          const sceneIdForCommit = targetSceneId;
          const expectedRevisionForCommit = expectedRevision;

          const rollbackCreatedDraft = async () => {
            if (!createdNewScene) {
              return;
            }
            try {
              await deleteSceneAsync({ id: sceneIdForCommit });
            } catch (rollbackErr) {
              console.error(
                "Failed to rollback newly-created scene draft:",
                rollbackErr,
              );
            }
          };

          const cleanupUploadedAssetKeys = async (fileKeys: string[]) => {
            if (fileKeys.length === 0) {
              return;
            }
            try {
              await cleanupSceneAssetUploadsAction({
                sceneId: sceneIdForCommit,
                fileKeys,
              });
            } catch (cleanupErr) {
              console.error(
                "Failed to cleanup uploaded scene assets:",
                cleanupErr,
              );
            }
          };

          const uploadedAssetKeys: string[] = [];

          // 同時最多 MAX_CONCURRENT_ASSET_UPLOADS 個檔案在雜湊／上傳，大量圖片
          // 不會一次佔滿頻寬與記憶體。一旦有檔案失敗，這次存檔注定不提交，排隊
          // 中的檔案就不再上傳（上傳了也只會被清掉）；已在途的照常完成並記下
          // key 供清理。不做自動重試。
          const uploadAssetFiles = async (
            files: AssetUpload[],
          ): Promise<boolean> => {
            if (files.length === 0) {
              return true;
            }
            const gate = createTransferGate(MAX_CONCURRENT_ASSET_UPLOADS);
            let failure: { reason: unknown } | undefined;
            const keys = await Promise.all(
              files.map(({ file, excalidrawFileId }) =>
                gate.run(async () => {
                  if (failure) return undefined;
                  try {
                    const contentHash = await sha256Hex(file);
                    const uploadResult = await startAssetUpload([file], {
                      sceneId: sceneIdForCommit,
                      excalidrawFileId,
                      contentHash,
                    });
                    return assertSingleUploadResult(
                      uploadResult,
                      `Asset ${excalidrawFileId}`,
                    );
                  } catch (error) {
                    failure ??= { reason: error };
                    return undefined;
                  }
                }),
              ),
            );
            for (const key of keys) {
              if (key !== undefined) uploadedAssetKeys.push(key);
            }

            if (failure) {
              console.error(
                "Asset upload failed before scene save:",
                failure.reason,
              );
              return false;
            }
            return true;
          };

          if (!(await uploadAssetFiles(filesToUpload))) {
            if (stillOnPersonalCanvas()) markCurrentSceneDirty();
            await cleanupUploadedAssetKeys(uploadedAssetKeys);
            await rollbackCreatedDraft();
            setStatus("error");
            toast.error(t("app.cloudUpload.toast.error.upload"));
            return false;
          }

          const commitScene = async () =>
            await saveSceneAction({
              id: sceneIdForCommit,
              name: sceneName,
              // Canvas-only saves preserve the description. An explicit "" clears it.
              ...(options?.description !== undefined
                ? { description: options.description }
                : {}),
              workspaceId: effectiveWorkspaceId,
              data: base64Data,
              categories: options?.categories,
              expectedRevision: expectedRevisionForCommit,
            });

          let result: Awaited<ReturnType<typeof saveSceneAction>>;
          try {
            result = await commitScene();

            if (!result.ok && result.error === APP_ERROR.SCENE_ASSETS_MISSING) {
              // 伺服器拒絕提交缺少資產紀錄的文件（紀錄可能被並發清理或 GC
              // 回收，或上面的 skip 讀到過期集合）。重新上傳缺少的資產後重試
              // 一次；再失敗則走一般失敗路徑，場景保持 dirty。先前因已存而略過
              // 準備的檔案，這時才補壓縮。
              const missingIds = new Set(result.missingFileIds ?? []);
              const preparedIds = new Set(
                filesToUpload.map(({ excalidrawFileId }) => excalidrawFileId),
              );
              const unpreparedIds = new Set(
                [...missingIds].filter((id) => !preparedIds.has(id)),
              );
              const canRetry =
                missingIds.size > 0 &&
                [...unpreparedIds].every((id) => storedFileIds.has(id));
              const retryFiles = canRetry
                ? [
                    ...filesToUpload.filter(({ excalidrawFileId }) =>
                      missingIds.has(excalidrawFileId),
                    ),
                    ...(unpreparedIds.size > 0
                      ? toAssetUploads(
                          await prepareSceneFilesForExport(elements, files, {
                            encryptionKey: null,
                            include: (id) => unpreparedIds.has(id),
                          }),
                        )
                      : []),
                  ]
                : [];
              if (
                canRetry &&
                retryFiles.length === missingIds.size &&
                (await uploadAssetFiles(retryFiles))
              ) {
                result = await commitScene();
              }
            }
          } catch (saveErr) {
            if (stillOnPersonalCanvas()) markCurrentSceneDirty();
            await cleanupUploadedAssetKeys(uploadedAssetKeys);
            // A lost response can follow a successful commit. Finalization
            // keeps the draft revision, so even that revision cannot prove
            // the scene is disposable. Only clean up unreferenced assets.
            throw saveErr;
          }

          if (!result.ok) {
            if (stillOnPersonalCanvas()) markCurrentSceneDirty();
            await cleanupUploadedAssetKeys(uploadedAssetKeys);
            if (
              result.error !== APP_ERROR.SCENE_CONFLICT &&
              result.error !== APP_ERROR.SCENE_NOT_FOUND
            )
              await rollbackCreatedDraft();

            if (result.error === APP_ERROR.SCENE_NOT_FOUND) {
              if (!createdNewScene && stillOnPersonalCanvas()) {
                clearCurrentScene();
                onSceneNotFoundError();
              }
              setStatus("idle");
              return false;
            }
            if (result.error === APP_ERROR.SCENE_CONFLICT) {
              setStatus("idle");
              if (!detached && !stillOnPersonalCanvas()) return false;
              setLastConflict({
                ...(detached ? { roomSource: true } : {}),
                sceneId: result.data?.id ?? sceneIdForCommit,
                remoteRevision: result.data?.revision,
              });
              return false;
            }
            throw new Error(result.message ?? result.error);
          }
          const { id, revision, isPublished } = result.data;

          if (detached || getEditorStorageMode() === "room") {
            if (!detached || options?.roomAction === "source") {
              updatePreservedPersonalDraft(
                String(id),
                revision,
                {
                  elements: [...elements],
                  appState: { ...appState, name: sceneName },
                  files,
                },
                detached ? String(id) : (capturedSceneId ?? null),
                detached ? undefined : capturedContent,
                detached ? undefined : capturedGeneration,
              );
            }
          } else if (stillOnPersonalCanvas()) {
            const current = getCurrentSceneSnapshot(excalidrawAPI);
            const hasNewChanges =
              !current || hasSceneContentChanged(current, capturedContent);
            const identity = getCurrentSceneIdentity();
            const acknowledgedRevision =
              identity.id === String(id)
                ? Math.max(revision, identity.revision ?? 0)
                : revision;
            // Another tab may have cached different content at the same
            // base revision. Pair this acknowledgement with our own canvas.
            if (matchesStoredScene(identity)) {
              if (
                !current ||
                !saveToLocalStorage(
                  current.elements,
                  current.appState,
                  cleanUnusedFiles(current.elements, current.files),
                )
              ) {
                clearLocalSceneContent();
              }
            }
            syncCurrentScene({
              fromCloudSave: true,
              id: String(id),
              revision: acknowledgedRevision,
              workspaceId: effectiveWorkspaceId,
              ...(hasNewChanges ? { isDirty: true } : {}),
            });
          }

          const uploadThumbnail = async () => {
            try {
              await withRequestDeadline(PREVIEW_TIMEOUT_MS, async (signal) => {
                const pngBlob = await exportSceneThumbnail(
                  elements,
                  appState,
                  files,
                );
                signal.throwIfAborted();
                const thumbnailFile = new File([pngBlob], "thumbnail.png", {
                  type: "image/png",
                });
                const thumbnailResult = await startThumbnailUpload(
                  [thumbnailFile],
                  {
                    sceneId: id,
                    revision,
                  },
                );
                assertSingleUploadResult(thumbnailResult, "Thumbnail");
                // A visible dashboard may have refetched before the callback.
                void utils.scene.getUserScenesInfinite.invalidate();
              });
            } catch (thumbErr) {
              // 縮圖失敗不影響已完成的 scene + asset commit
              console.error(
                "Failed to generate/upload thumbnail after cloud upload:",
                thumbErr,
              );
            }
          };

          // 已發布場景：公開頁讀的是渲染成品而不是即時 sceneData，所以每次儲存後
          // 由作者的瀏覽器重新渲染淺／深兩份 SVG 並替換（render once, serve many）。
          // 與縮圖同一策略：失敗只記錄，不影響已 commit 的儲存；沒有成品或版本落後
          // 的舊場景也靠這裡在下次儲存自動補齊。
          const uploadPublishedRender = async () => {
            if (!isPublished) return;
            let artifactBytes: number | undefined;
            try {
              const rendered = await withRequestDeadline(
                PREVIEW_TIMEOUT_MS,
                () => renderPublishedArtifacts({ elements, appState, files }),
              );
              artifactBytes = rendered.artifact.size;
              // Budget separately for slow uplinks, allowing 8s per MiB
              // (roughly 1 Mbps) in addition to normal request overhead.
              const uploadTimeoutMs =
                PREVIEW_TIMEOUT_MS +
                Math.ceil(artifactBytes / (1024 * 1024)) * 8000;
              await withRequestDeadline(uploadTimeoutMs, async (signal) => {
                const artifacts = await uploadPublishedArtifacts({
                  sceneId: id,
                  rendered,
                  revision,
                });
                signal.throwIfAborted();
                const outcome = await setPublishedArtifactsAsync({
                  id,
                  artifacts,
                });
                if (!outcome.applied) {
                  // Expected races (another tab rendered a newer revision, the
                  // scene was unpublished meanwhile): nothing for the author to
                  // act on, the next save re-renders anyway.
                  console.warn(
                    "Published artifacts were not applied:",
                    outcome.reason,
                  );
                }
              });
            } catch (renderErr) {
              // The save itself is committed; only the public page is stale.
              // Say so — a silent console line would hide an oversized artifact
              // (upload limit) or a broken render until a visitor notices.
              console.error(
                "Failed to render/upload published artifacts after cloud upload:",
                renderErr,
              );
              toast.error(
                artifactBytes !== undefined
                  ? t("app.cloudUpload.toast.error.publishedArtifactsUpload", {
                      size: formatMegabytes(artifactBytes),
                    })
                  : t("app.cloudUpload.toast.error.publishedArtifactsRender"),
              );
            }
          };

          // Both callbacks are revision-guarded and report their own errors.
          // A slow preview must not block the next save or navigation.
          void uploadThumbnail();
          void uploadPublishedRender();

          setStatus("success");

          // 可選地顯示成功 toast（由呼叫端統一顯示避免重複）
          if (!options?.suppressSuccessToast) {
            toast.success(
              t(
                detached
                  ? options?.roomAction === "source"
                    ? "storage.originalSaved"
                    : "storage.personalCopySaved"
                  : "app.cloudUpload.toast.success",
              ),
            );
          }

          // 完成雲端上傳後，讓清單失效以取得最新資料；
          // 上傳對話框可能新建分類，一併失效分類清單
          void utils.scene.getUserScenesInfinite.invalidate();
          void utils.category.list.invalidate();
        } catch (e) {
          console.error("Failed to save scene record to DB:", e);
          setStatus("error");
          toast.error(t("app.cloudUpload.toast.error.upload"));
          return false;
        }

        return true;
      } catch (err) {
        console.error("Unexpected error during cloud upload:", err);
        setStatus("error");
        toast.error(t("app.cloudUpload.toast.error.upload"));
        return false;
      } finally {
        uploadInFlightRef.current = false;
      }
    },
    [
      startAssetUpload,
      startThumbnailUpload,
      uploadPublishedArtifacts,
      setPublishedArtifactsAsync,
      deleteSceneAsync,
      excalidrawAPI,
      utils,
      t,
      onSceneNotFoundError,
      syncCurrentScene,
      clearCurrentScene,
      markCurrentSceneDirty,
      getCanvasSaveGeneration,
      getCurrentSceneIdentity,
    ],
  );

  const resetStatus = useCallback(() => setStatus("idle"), []);
  const clearLastConflict = useCallback(() => setLastConflict(null), []);

  // 僅暴露受控 API，避免外部直接改狀態造成混亂
  return {
    uploadSceneToCloud,
    status,
    resetStatus,
    currentSceneId,
    clearCurrentScene,
    lastConflict,
    clearLastConflict,
  } as const;
}
