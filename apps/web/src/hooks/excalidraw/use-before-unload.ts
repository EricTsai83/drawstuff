import { useEffect, useCallback } from "react";
import type { ExcalidrawImperativeAPI } from "@drawstuff/excalidraw-adapter/types";
import { cleanUnusedFiles, saveToLocalStorage } from "@/lib/excalidraw";
import { matchesStoredScene } from "@/data/local-storage";
import {
  getLocalSceneSaveIssue,
  setLocalSceneSaveIssue,
} from "@/data/local-scene-save-status";
import { useSceneSession } from "@/hooks/scene-session-context";
import { isLocalScenePersistencePaused } from "@/data/local-scene-persistence";

export const useBeforeUnload = (
  excalidrawAPI: ExcalidrawImperativeAPI | null,
) => {
  const { getCurrentSceneIdentity } = useSceneSession();
  const handleBeforeUnload = useCallback(
    (event: BeforeUnloadEvent) => {
      if (!excalidrawAPI || isLocalScenePersistencePaused()) return;

      const scene = getCurrentSceneIdentity();
      const elements = excalidrawAPI.getSceneElements();
      if (!matchesStoredScene(scene)) {
        if (
          scene.isDirty ||
          (!scene.id &&
            (elements.length > 0 || getLocalSceneSaveIssue() === "other-tab"))
        ) {
          setLocalSceneSaveIssue("other-tab");
          event.preventDefault();
          event.returnValue = true;
        }
        return;
      }
      const appState = excalidrawAPI.getAppState();
      const files = excalidrawAPI.getFiles();

      // 清理未使用的文件
      const cleanedFiles = cleanUnusedFiles(elements, files);

      // 保存到 localStorage
      if (!saveToLocalStorage(elements, appState, cleanedFiles)) {
        event.preventDefault();
        event.returnValue = true;
      }
    },
    [excalidrawAPI, getCurrentSceneIdentity],
  );

  useEffect(() => {
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [handleBeforeUnload]);
};
