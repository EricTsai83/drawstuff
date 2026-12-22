// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/excalidraw", () => ({
  cleanUnusedFiles: vi.fn((_elements: unknown, files: unknown) => files),
  saveToLocalStorage: vi.fn(() => true),
}));

import type { ExcalidrawImperativeAPI } from "@drawstuff/excalidraw-adapter/types";
import {
  pauseLocalScenePersistence,
  resumeLocalScenePersistence,
} from "@/data/local-scene-persistence";
import { STORAGE_KEYS } from "@/config/app-constants";
import { SceneSessionProvider } from "@/hooks/scene-session-context";
import { useBeforeUnload } from "@/hooks/excalidraw/use-before-unload";
import { saveToLocalStorage } from "@/lib/excalidraw";

const saveToLocalStorageMock = vi.mocked(saveToLocalStorage);
const excalidrawAPI = {
  getSceneElements: () => [],
  getAppState: () => ({}),
  getFiles: () => ({}),
} as unknown as ExcalidrawImperativeAPI;

function Probe() {
  useBeforeUnload(excalidrawAPI);
  return null;
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  resumeLocalScenePersistence("sign-out");
  localStorage.clear();
  localStorage.setItem(STORAGE_KEYS.CURRENT_SCENE_ID, "a");
  localStorage.setItem(STORAGE_KEYS.CURRENT_SCENE_REVISION, "1");
  localStorage.setItem(STORAGE_KEYS.CURRENT_SCENE_IS_DIRTY, "true");
  saveToLocalStorageMock.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <SceneSessionProvider>
        <Probe />
      </SceneSessionProvider>,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resumeLocalScenePersistence("sign-out");
});

describe("sign-out beforeunload guard", () => {
  it("normally caches the current canvas on unload", () => {
    window.dispatchEvent(new Event("beforeunload"));
    expect(saveToLocalStorageMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["b", "1"],
    ["a", "2"],
  ])(
    "protects another tab's %s revision %s and warns about unsaved work",
    (id, revision) => {
      localStorage.setItem(STORAGE_KEYS.CURRENT_SCENE_ID, id);
      localStorage.setItem(STORAGE_KEYS.CURRENT_SCENE_REVISION, revision);
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      expect(saveToLocalStorageMock).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(true);
    },
  );

  it("warns if the last write exceeds local storage capacity", () => {
    saveToLocalStorageMock.mockReturnValueOnce(false);
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("does not write the cleared canvas cache back during sign-out", () => {
    pauseLocalScenePersistence("sign-out");
    window.dispatchEvent(new Event("beforeunload"));
    expect(saveToLocalStorageMock).not.toHaveBeenCalled();
  });
});
