// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  AppState,
  ExcalidrawImperativeAPI,
  OrderedExcalidrawElement,
} from "@drawstuff/excalidraw-adapter/types";
import { STORAGE_KEYS } from "@/config/app-constants";
import { rememberCanvasVersion } from "@/data/local-storage";
import {
  pauseLocalScenePersistence,
  resumeLocalScenePersistence,
} from "@/data/local-scene-persistence";
import {
  getLocalSceneSaveIssue,
  setLocalSceneSaveIssue,
} from "@/data/local-scene-save-status";
import { useLocalDraftSync } from "@/hooks/excalidraw/use-local-draft-sync";
import {
  SceneSessionProvider,
  useSceneSession,
} from "@/hooks/scene-session-context";

const updateScene = vi.fn();
const addFiles = vi.fn();
const cancel = vi.fn();
const object = (version: number) =>
  ({
    type: "rectangle",
    id: "a",
    version,
    versionNonce: version,
  }) as OrderedExcalidrawElement;
let current: OrderedExcalidrawElement[];
let state: AppState;
const api = {
  getSceneElements: () => current,
  getAppState: () => state,
  getFiles: () => ({}),
  updateScene,
  addFiles,
} as unknown as ExcalidrawImperativeAPI;
function Probe() {
  const { reloadSceneSession } = useSceneSession();
  const { observe } = useLocalDraftSync(api, cancel);
  useEffect(() => {
    reloadSceneSession();
    observe({ elements: current, appState: state, files: {} });
  }, [reloadSceneSession, observe]);
  return null;
}

let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  localStorage.clear();
  rememberCanvasVersion();
  current = [object(1)];
  state = { name: "Local", scrollX: 10 } as AppState;
  root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      <SceneSessionProvider>
        <Probe />
      </SceneSessionProvider>,
    ),
  );
  localStorage.setItem(STORAGE_KEYS.VERSION_DATA_STATE, "2");
  localStorage.setItem(STORAGE_KEYS.VERSION_FILES, "2");
  localStorage.setItem(
    STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS,
    JSON.stringify([object(2)]),
  );
  localStorage.setItem(
    STORAGE_KEYS.LOCAL_STORAGE_APP_STATE,
    JSON.stringify({ name: "Updated", scrollX: 999 }),
  );
  localStorage.setItem(
    STORAGE_KEYS.LOCAL_STORAGE_FILES,
    JSON.stringify({
      file: { id: "file", dataURL: "data:image/png;base64,AA==" },
    }),
  );
});
afterEach(() => {
  act(() => root.unmount());
  resumeLocalScenePersistence("collaboration-canvas");
  setLocalSceneSaveIssue(null);
});
function notify() {
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: STORAGE_KEYS.VERSION_DATA_STATE,
      newValue: "2",
    }),
  );
}
it.each([
  "newElement",
  "editingTextElement",
  "resizingElement",
  "selectedElementsAreBeingDragged",
])("does not interrupt %s, catches up when focused", (key) => {
  state = { ...state, [key]: true };
  notify();
  expect(updateScene).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
  state = { ...state, [key]: null };
  window.dispatchEvent(new Event("focus"));
  expect(updateScene).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      elements: [object(2)],
      appState: { ...state, name: "Updated", scrollX: 10 },
      captureUpdate: "NEVER",
    }),
  );
  expect(addFiles).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
  notify();
  expect(updateScene).toHaveBeenCalledOnce();
});
it("leaves conflicting content and its pending save alone", () => {
  current = [object(3)];
  notify();
  expect(getLocalSceneSaveIssue()).toBe("other-tab");
  expect(updateScene).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
});
it("never injects a local draft into a collaboration canvas", () => {
  pauseLocalScenePersistence("collaboration-canvas");
  notify();
  expect(addFiles).not.toHaveBeenCalled();
  expect(updateScene).not.toHaveBeenCalled();
});
