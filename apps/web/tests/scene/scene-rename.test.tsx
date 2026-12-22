// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "@/config/app-constants";
import {
  SceneSessionProvider,
  useSceneSession,
} from "@/hooks/scene-session-context";
import { useSceneRename } from "@/hooks/excalidraw/use-scene-rename";
import { useEditorCollaboration } from "@/components/excalidraw/use-editor-collaboration";
import type { ExcalidrawImperativeAPI } from "@drawstuff/excalidraw-adapter/types";

vi.mock("nuqs", () => ({ useQueryState: () => [null, vi.fn()] }));
vi.mock("@/hooks/excalidraw/use-canvas-handoff", () => ({
  useCanvasHandoff: () => ({}),
}));
vi.mock("@/hooks/excalidraw/use-collaboration-room", () => ({
  useCollaborationRoom: () => ({ ownsCanvas: false }),
}));

const { mutate, toastError } = vi.hoisted(() => ({
  mutate: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("@/hooks/use-app-i18n", () => ({
  useAppI18n: () => ({ t: (key: string) => key }),
}));
vi.mock("@/trpc/react", () => ({
  api: {
    useUtils: () => ({
      scene: {
        getUserScenesInfinite: { invalidate: vi.fn() },
        getScene: { invalidate: vi.fn() },
      },
    }),
    scene: { renameScene: { useMutation: () => ({ mutateAsync: mutate }) } },
  },
}));

let session: ReturnType<typeof useSceneSession>;
let rename: ReturnType<typeof useSceneRename>;
let root: ReturnType<typeof createRoot>;
const setName = vi.fn();
const getAppState = vi.fn(() => ({ name: "Original" }));
const canvas = { getAppState } as unknown as ExcalidrawImperativeAPI;
function Probe() {
  const current = useSceneSession();
  const onRename = useSceneRename();
  useEditorCollaboration({
    excalidrawAPI: canvas,
    session: null,
    currentSceneId: current.currentSceneId,
    hasCurrentCanvasContent: () => true,
    uploadSceneToCloud: vi.fn(),
    sceneChangeConfirm: {
      requestSceneChangeDecision: vi.fn(),
      cancelSceneChangeDialog: vi.fn(),
      setSceneChangeDialogLoading: vi.fn(),
    },
    handleSceneChange: vi.fn(),
    handleSetSceneName: setName,
    cancelPendingSceneSave: vi.fn(),
  });
  useEffect(() => {
    session = current;
    rename = onRename;
  });
  return null;
}

beforeEach(() => {
  localStorage.clear();
  root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      <SceneSessionProvider>
        <Probe />
      </SceneSessionProvider>,
    ),
  );
  act(() =>
    session.syncCurrentScene({ id: "a", revision: 2, workspaceId: "first" }),
  );
});
afterEach(() => {
  act(() => root.unmount());
  vi.clearAllMocks();
  localStorage.clear();
});

it("renames the open scene and leaves another tab's cache alone", async () => {
  localStorage.setItem(STORAGE_KEYS.CURRENT_SCENE_ID, "b");
  localStorage.setItem(STORAGE_KEYS.CURRENT_SCENE_REVISION, "9");
  mutate.mockResolvedValueOnce({ id: "a", revision: 3 });
  await act(() => rename("Edited"));
  expect(mutate).toHaveBeenCalledWith({
    id: "a",
    name: "Edited",
    expectedRevision: 2,
  });
  expect(session.lastSyncedRevision).toBe(3);
  expect(localStorage.getItem(STORAGE_KEYS.CURRENT_SCENE_ID)).toBe("b");
  expect(localStorage.getItem(STORAGE_KEYS.CURRENT_SCENE_REVISION)).toBe("9");
});

it("keeps the local name dirty on conflict and never retries against a different scene", async () => {
  mutate.mockRejectedValueOnce({ data: { code: "CONFLICT" } });
  await act(() => rename("Changed"));
  expect(session.isDirty).toBe(true);
  expect(session.lastSyncedRevision).toBe(2);
  expect(toastError).toHaveBeenCalledWith("toast.scene.remoteConflict");
  expect(mutate).toHaveBeenCalledOnce();
});

it("ignores a late response after the editor moves to another canvas", async () => {
  mutate.mockResolvedValueOnce({ id: "a", revision: 3 });
  const saving = rename("Changed");
  act(() => session.syncCurrentScene({ id: "b", revision: 2 }));
  await act(() => saving);
  expect(session.getCurrentSceneIdentity()).toMatchObject({
    id: "b",
    revision: 2,
  });
});

it("only accepts consecutive metadata revisions and preserves pending drawing edits", () => {
  act(() => {
    session.markCurrentSceneDirty();
    session.acknowledgeSceneMetadata({
      id: "a",
      revision: 4,
      workspaceId: "wrong",
    });
  });
  expect(session.getCurrentSceneIdentity()).toMatchObject({
    revision: 2,
    workspaceId: "first",
    isDirty: true,
  });
  act(() =>
    session.acknowledgeSceneMetadata({
      id: "a",
      revision: 3,
      workspaceId: "second",
    }),
  );
  expect(session.getCurrentSceneIdentity()).toMatchObject({
    revision: 3,
    workspaceId: "second",
    isDirty: true,
  });
});

const dashboardRename = {
  id: "a",
  revision: 3,
  rename: { from: "Original", to: "Renamed" },
};

it("applies a dashboard rename to the live editor without clearing drawing edits", () => {
  act(() => {
    session.markCurrentSceneDirty();
    session.acknowledgeSceneMetadata(dashboardRename);
  });
  expect(setName).toHaveBeenCalledWith("Renamed");
  expect(session.lastSyncedRevision).toBe(3);
  expect(session.isDirty).toBe(true);
});

it("does not adopt the dashboard revision over a concurrent local rename", () => {
  getAppState.mockReturnValueOnce({ name: "Local" });
  act(() => session.acknowledgeSceneMetadata(dashboardRename));
  expect(setName).not.toHaveBeenCalled();
  expect(session.lastSyncedRevision).toBe(2);
});
