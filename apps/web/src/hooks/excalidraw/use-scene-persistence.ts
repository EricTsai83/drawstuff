import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@drawstuff/excalidraw-adapter/types";
import type { OrderedExcalidrawElement } from "@drawstuff/excalidraw-adapter/types";
import { matchesStoredScene } from "@/data/local-storage";
import { setLocalSceneSaveIssue } from "@/data/local-scene-save-status";
import {
  getLocalScenePersistenceGeneration,
  isLocalScenePersistencePaused,
} from "@/data/local-scene-persistence";
import { useLocalDraftSync } from "./use-local-draft-sync";
import { useDebounce } from "@/hooks/use-debounce";
import { saveData } from "@/lib/excalidraw";
import { useSceneSession } from "@/hooks/scene-session-context";

export type UseScenePersistenceResult = {
  sceneName: string;
  handleSceneChange: (
    elements: readonly OrderedExcalidrawElement[],
    appState: AppState,
    files: BinaryFiles,
  ) => void;
  handleSetSceneName: (newName: string) => void;
  cancelPendingSceneSave: () => void;
};

export function useScenePersistence(
  excalidrawAPI?: ExcalidrawImperativeAPI | null,
): UseScenePersistenceResult {
  const [sceneName, setSceneName] = useState<string>("");
  const {
    currentSceneId,
    getCurrentSceneIdentity,
    getCanvasGeneration,
    markCurrentSceneDirty,
    shouldSuppressDirtyTracking,
  } = useSceneSession();
  const queuedWrite = useRef<AbortController | null>(null);
  const [debouncedSave, cancelTimer, flushTimer] = useDebounce(
    (
      data: Parameters<typeof saveData>[0],
      generation: number,
      persistenceGeneration: number,
    ) => {
      if (isLocalScenePersistencePaused()) return;
      const write = () => {
        if (
          isLocalScenePersistencePaused() ||
          generation !== getCanvasGeneration() ||
          persistenceGeneration !== getLocalScenePersistenceGeneration()
        )
          return;
        const scene = getCurrentSceneIdentity();
        if (!matchesStoredScene(scene)) {
          if (!scene.id && sync()) return;
          if (scene.isDirty || !scene.id) setLocalSceneSaveIssue("other-tab");
          return;
        }
        if (saveData(data)) observe(data, true);
      };
      // Serialize the read/check/write across tabs where Web Locks is available.
      // Storage remains localStorage, including the synchronous unload fallback.
      if (!navigator.locks || getCurrentSceneIdentity().id) return write();
      const controller = new AbortController();
      queuedWrite.current = controller;
      void navigator.locks
        .request("drawstuff-local-draft", { signal: controller.signal }, write)
        .catch(() => {
          if (!controller.signal.aborted) setLocalSceneSaveIssue("failed");
        })
        .finally(() => {
          if (queuedWrite.current === controller) queuedWrite.current = null;
        });
    },
    300,
  );
  const cancelPendingSave = useCallback(() => {
    cancelTimer();
    queuedWrite.current?.abort();
    queuedWrite.current = null;
  }, [cancelTimer]);
  const { sync, observe } = useLocalDraftSync(excalidrawAPI, cancelPendingSave);
  useEffect(() => {
    // A mobile browser can suspend timers without sending beforeunload.
    // Drain only pending work through the normal ownership and lock checks.
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushTimer();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", flushTimer);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", flushTimer);
      // Client navigation can unmount the editor without a pagehide.
      // Let queued lock requests finish under the same ownership checks.
      flushTimer();
    };
  }, [flushTimer]);

  // Local flag for synchronous programmatic updates (e.g. handleSetSceneName).
  // Set to true before updateScene, reset immediately after — no timers needed
  // because updateScene triggers onChange synchronously within the same call stack.
  const skipDirtyRef = useRef(false);

  // 初始同步一次目前名稱
  useEffect(
    function syncInitialNameFromAPI() {
      if (!excalidrawAPI) return;
      try {
        const currentName =
          (excalidrawAPI.getName?.() as string | undefined) ??
          excalidrawAPI.getAppState()?.name ??
          "";
        setSceneName(currentName ?? "");
      } catch {
        setSceneName("");
      }
    },
    [excalidrawAPI],
  );

  const handleSceneChange = useCallback(
    (
      elements: readonly OrderedExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles,
    ): void => {
      setSceneName(appState.name ?? "");
      if (isLocalScenePersistencePaused()) {
        cancelPendingSave();
        return;
      }
      if (
        currentSceneId &&
        !skipDirtyRef.current &&
        !shouldSuppressDirtyTracking()
      ) {
        markCurrentSceneDirty();
      }
      const change = { elements, appState, files };
      queuedWrite.current?.abort();
      observe(change);
      debouncedSave(
        change,
        getCanvasGeneration(),
        getLocalScenePersistenceGeneration(),
      );
    },
    [
      currentSceneId,
      observe,
      debouncedSave,
      getCanvasGeneration,
      cancelPendingSave,
      markCurrentSceneDirty,
      shouldSuppressDirtyTracking,
    ],
  );

  const handleSetSceneName = useCallback(
    (newName: string): void => {
      if (!excalidrawAPI) return;
      skipDirtyRef.current = true;
      try {
        const currentAppState = excalidrawAPI.getAppState();
        excalidrawAPI.updateScene({
          appState: { ...currentAppState, name: newName },
        });
      } catch (error) {
        console.error("Failed to update scene name:", error);
      } finally {
        skipDirtyRef.current = false;
      }
    },
    [excalidrawAPI],
  );

  return {
    sceneName,
    handleSceneChange,
    handleSetSceneName,
    cancelPendingSceneSave: cancelPendingSave,
  };
}
