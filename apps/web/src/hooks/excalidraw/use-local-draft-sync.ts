import { useCallback, useEffect, useRef } from "react";
import { EXCALIDRAW_CAPTURE_UPDATE_ACTION } from "@drawstuff/excalidraw-adapter/client";
import type { ExcalidrawImperativeAPI } from "@drawstuff/excalidraw-adapter/types";
import { STORAGE_KEYS } from "@/config/app-constants";
import {
  adoptLocalDraftVersion,
  matchesStoredScene,
  readChangedLocalDraft,
} from "@/data/local-storage";
import { setLocalSceneSaveIssue } from "@/data/local-scene-save-status";
import { useSceneSession } from "@/hooks/scene-session-context";
import { getEditorStorageMode } from "@/lib/editor-storage-mode";
import { captureSceneContent } from "@/lib/scene-content";
import { mergeLocalDraft } from "@/lib/local-draft-sync";
import type { saveData } from "@/lib/excalidraw";

type Change = Parameters<typeof saveData>[0];

export function useLocalDraftSync(
  api: ExcalidrawImperativeAPI | null | undefined,
  cancelSave: () => void,
) {
  const { getCurrentSceneIdentity, getCanvasGeneration, isSessionReady } =
    useSceneSession();
  const baseline = useRef<{
    generation: number;
    content: ReturnType<typeof captureSceneContent>;
  } | null>(null);

  const observe = useCallback(
    (data: Change, saved = false) => {
      if (data.appState.isLoading || getCurrentSceneIdentity().id) return;
      const generation = getCanvasGeneration();
      if (!saved && baseline.current?.generation === generation) return;
      baseline.current = { generation, content: captureSceneContent(data) };
    },
    [getCanvasGeneration, getCurrentSceneIdentity],
  );

  const sync = useCallback(() => {
    const scene = getCurrentSceneIdentity();
    const base = baseline.current;
    if (
      !api ||
      !isSessionReady ||
      scene.id ||
      scene.revision !== undefined ||
      base?.generation !== getCanvasGeneration() ||
      getEditorStorageMode() !== "personal" ||
      matchesStoredScene(scene)
    )
      return false;
    const state = api.getAppState();
    // Wait for the interaction to finish. The next debounced save retries.
    if (
      state.isLoading ||
      state.editingTextElement ||
      state.newElement ||
      state.resizingElement ||
      state.selectedElementsAreBeingDragged
    )
      return false;
    const incoming = readChangedLocalDraft();
    if (!incoming) return false;
    try {
      const merged = mergeLocalDraft(
        base.content,
        { elements: api.getSceneElements(), appState: state },
        incoming,
      );
      if (!merged) {
        setLocalSceneSaveIssue("other-tab");
        return false;
      }
      cancelSave();
      const existing = api.getFiles();
      const additions = Object.values(incoming.files).filter(
        (file) => !existing[file.id],
      );
      if (additions.length) api.addFiles(additions);
      api.updateScene({
        elements: merged.elements,
        appState: { ...state, ...merged.appState },
        captureUpdate: EXCALIDRAW_CAPTURE_UPDATE_ACTION.NEVER,
      });
      adoptLocalDraftVersion(incoming.version);
      baseline.current = {
        generation: base.generation,
        content: captureSceneContent(incoming),
      };
      setLocalSceneSaveIssue(null);
      return true;
    } catch {
      setLocalSceneSaveIssue("other-tab");
      return false;
    }
  }, [
    api,
    isSessionReady,
    cancelSave,
    getCanvasGeneration,
    getCurrentSceneIdentity,
  ]);

  useEffect(() => {
    if (!api || !isSessionReady) return;
    function onStorage(event: StorageEvent) {
      if (event.key === STORAGE_KEYS.VERSION_DATA_STATE && event.newValue)
        sync();
    }
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", sync);
    window.addEventListener("focus", sync);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", sync);
      window.removeEventListener("focus", sync);
    };
  }, [api, isSessionReady, sync]);
  return { observe, sync };
}
