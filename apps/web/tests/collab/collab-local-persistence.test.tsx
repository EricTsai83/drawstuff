// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `saveData` is the single entry point for caching the canvas in browser
 * storage. Mocked here so the assertion is "was the canvas cached?" rather than
 * "what ended up in localStorage", which is what the lock actually governs.
 */
vi.mock("@/lib/excalidraw", () => ({ saveData: vi.fn() }));

import type {
  AppState,
  OrderedExcalidrawElement,
} from "@drawstuff/excalidraw-adapter/types";

import {
  pauseLocalScenePersistence,
  resumeLocalScenePersistence,
} from "@/data/local-scene-persistence";
import { STORAGE_KEYS } from "@/config/app-constants";
import { useScenePersistence } from "@/hooks/excalidraw/use-scene-persistence";
import { SceneSessionProvider } from "@/hooks/scene-session-context";
import { saveData } from "@/lib/excalidraw";

const saveDataMock = vi.mocked(saveData);

/**
 * Behavioural coverage for the persistence lock: upstream pauses local caching
 * for the whole collaboration session, and Drawstuff engages the same mechanism
 * for a guest's room canvas. What matters is that a paused canvas is never
 * written, including a write that was already queued when the pause began.
 */

type Handlers = ReturnType<typeof useScenePersistence>;

/** Publishing the hook's result from an effect keeps `Probe`'s render pure. */
const probe: { handlers?: Handlers } = {};

function Probe({ onReady }: { onReady: (handlers: Handlers) => void }) {
  const handlers = useScenePersistence(null);
  useEffect(() => {
    onReady(handlers);
  }, [handlers, onReady]);
  return null;
}

const sceneChange = (): void => {
  probe.handlers?.handleSceneChange(
    [] as readonly OrderedExcalidrawElement[],
    { name: "scene" } as AppState,
    {},
  );
};

let container: HTMLDivElement | undefined;
let root: ReturnType<typeof createRoot> | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  saveDataMock.mockClear();
  resumeLocalScenePersistence("collaboration-canvas");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      <SceneSessionProvider>
        <Probe
          onReady={(ready) => {
            probe.handlers = ready;
          }}
        />
      </SceneSessionProvider>,
    );
  });
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  probe.handlers = undefined;
  vi.useRealTimers();
});

describe("local scene persistence under the collaboration lock", () => {
  it("caches the canvas while nothing holds the lock", () => {
    act(() => {
      sceneChange();
      vi.advanceTimersByTime(400);
    });
    expect(saveDataMock).toHaveBeenCalledTimes(1);
  });

  it("checks the shared scene again when a queued save actually runs", () => {
    act(() => {
      sceneChange();
      localStorage.setItem(STORAGE_KEYS.CURRENT_SCENE_ID, "other-tab");
      vi.advanceTimersByTime(400);
    });
    expect(saveDataMock).not.toHaveBeenCalled();
    localStorage.clear();
  });

  it("flushes a pending edit on client navigation without pagehide", () => {
    act(() => {
      sceneChange();
      root?.unmount();
      root = undefined;
      expect(saveDataMock).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(400);
    });
    expect(saveDataMock).toHaveBeenCalledTimes(1);
  });

  it("keeps a queued draft lock request alive across unmount", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const request = vi.fn(
      async (_name: string, options: LockOptions, write: () => void) => {
        await held;
        if (!options.signal?.aborted) write();
      },
    );
    vi.stubGlobal("navigator", { locks: { request } });
    try {
      act(() => {
        sceneChange();
        vi.advanceTimersByTime(400);
        root?.unmount();
        root = undefined;
      });
      expect(saveDataMock).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledTimes(1);
      release();
      await request.mock.results[0]?.value;
      expect(saveDataMock).toHaveBeenCalledTimes(1);
    } finally {
      release();
      vi.unstubAllGlobals();
    }
  });

  it("flushes only the latest queued change on hide, once across both events", () => {
    const visibility = vi.spyOn(document, "visibilityState", "get");
    try {
      act(() => {
        sceneChange();
        sceneChange();
        visibility.mockReturnValue("visible");
        document.dispatchEvent(new Event("visibilitychange"));
        expect(saveDataMock).not.toHaveBeenCalled();
        visibility.mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
        expect(saveDataMock).toHaveBeenCalledTimes(1);
        window.dispatchEvent(new Event("pagehide"));
        vi.advanceTimersByTime(400);
      });
      expect(saveDataMock).toHaveBeenCalledTimes(1);
    } finally {
      visibility.mockRestore();
    }
  });

  it("flushes pending edits on pagehide even without a visibility event", () => {
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
      expect(saveDataMock).not.toHaveBeenCalled();
      sceneChange();
      window.dispatchEvent(new Event("pagehide"));
      expect(saveDataMock).toHaveBeenCalledTimes(1);
    });
  });

  it("drops a pending write across a room transition before pagehide", () => {
    act(() => {
      sceneChange();
      pauseLocalScenePersistence("collaboration-canvas");
      resumeLocalScenePersistence("collaboration-canvas");
      window.dispatchEvent(new Event("pagehide"));
      vi.advanceTimersByTime(400);
    });
    expect(saveDataMock).not.toHaveBeenCalled();
  });

  it("does not cache the canvas while the lock is held", () => {
    pauseLocalScenePersistence("collaboration-canvas");
    act(() => {
      sceneChange();
      vi.advanceTimersByTime(400);
    });
    // A guest's canvas is another user's room content with no owned scene to
    // cache it for, so it must not reach this machine's storage.
    expect(saveDataMock).not.toHaveBeenCalled();
  });

  it("cancels a save that was already queued when the lock was taken", () => {
    act(() => {
      sceneChange(); // queues a debounced save
    });
    pauseLocalScenePersistence("collaboration-canvas");
    act(() => {
      sceneChange(); // the pause is observed here and cancels the queued save
      vi.advanceTimersByTime(400);
    });
    expect(saveDataMock).not.toHaveBeenCalled();
  });

  it("resumes caching once the lock is released", () => {
    pauseLocalScenePersistence("collaboration-canvas");
    act(() => {
      sceneChange();
      vi.advanceTimersByTime(400);
    });
    expect(saveDataMock).not.toHaveBeenCalled();

    resumeLocalScenePersistence("collaboration-canvas");
    act(() => {
      sceneChange();
      vi.advanceTimersByTime(400);
    });
    expect(saveDataMock).toHaveBeenCalledTimes(1);
  });
});
