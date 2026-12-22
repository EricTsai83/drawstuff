// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import type {
  AppState,
  OrderedExcalidrawElement,
} from "@drawstuff/excalidraw-adapter/types";
import { STORAGE_KEYS } from "@/config/app-constants";
import {
  adoptLocalDraftVersion,
  clearCurrentSceneSessionFromStorage,
  matchesStoredScene,
  readChangedLocalDraft,
  rememberCanvasVersion,
} from "@/data/local-storage";
import { captureSceneContent } from "@/lib/scene-content";
import { mergeLocalDraft } from "@/lib/local-draft-sync";

const rect = (id: string, version = 1, versionNonce = version) =>
  ({
    id,
    version,
    versionNonce,
    type: "rectangle",
    x: 20,
    y: 20,
    width: 60,
    height: 30,
    index: id,
    isDeleted: false,
  }) as unknown as OrderedExcalidrawElement;
const state = {
  name: "First",
  scrollX: 10,
  viewBackgroundColor: "#ffffff",
} as AppState;
const draft = (
  elements: OrderedExcalidrawElement[],
  changes: Partial<AppState> = {},
) => ({ elements, appState: { ...state, ...changes } });
const a = rect("a0");
const b = rect("a1");
const base = captureSceneContent(draft([a, b]));

describe("merging local drafts", () => {
  it("keeps different edits and never adopts a remote viewport", () => {
    const result = mergeLocalDraft(
      base,
      draft([rect("a0", 2), b]),
      draft([a, rect("a1", 2)], { name: "Second", scrollX: 90 }),
    );
    expect(result?.elements.map((el) => [el.id, el.version])).toEqual([
      ["a0", 2],
      ["a1", 2],
    ]);
    expect(result?.appState).toEqual({ name: "Second" });
  });
  it("respects local and remote deletions", () => {
    expect(mergeLocalDraft(base, draft([a]), draft([b]))?.elements).toEqual([]);
  });
  it("blocks diverging edits to one element or a deletion against an edit", () => {
    const local = draft([rect("a0", 2), b]);
    expect(
      mergeLocalDraft(base, local, draft([rect("a0", 2, 3), b])),
    ).toBeNull();
    expect(mergeLocalDraft(base, local, draft([b]))).toBeNull();
    expect(mergeLocalDraft(base, draft([b]), local)).toBeNull();
  });
  it("blocks conflicting names, while preserving a local rename during a remote background change", () => {
    const renamed = draft([a, b], { name: "Local" });
    expect(
      mergeLocalDraft(base, renamed, draft([a, b], { name: "Other" })),
    ).toBeNull();
    expect(
      mergeLocalDraft(
        base,
        renamed,
        draft([a, b], { viewBackgroundColor: "#ccc" }),
      )?.appState,
    ).toEqual({ viewBackgroundColor: "#ccc" });
  });
});
describe("reading the latest committed version", () => {
  beforeEach(() => {
    localStorage.clear();
    rememberCanvasVersion();
    localStorage.setItem(STORAGE_KEYS.VERSION_DATA_STATE, "123");
    localStorage.setItem(STORAGE_KEYS.VERSION_FILES, "123");
    localStorage.setItem(
      STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS,
      JSON.stringify([a]),
    );
    localStorage.setItem(
      STORAGE_KEYS.LOCAL_STORAGE_APP_STATE,
      JSON.stringify(state),
    );
    localStorage.setItem(STORAGE_KEYS.LOCAL_STORAGE_FILES, "{}");
  });
  it("adopts a change once, and stays stale if a newer write raced with adoption", () => {
    const tab = { id: undefined, revision: undefined };
    const change = readChangedLocalDraft();
    expect(change?.elements).toEqual([a]);
    expect(matchesStoredScene(tab)).toBe(false);
    localStorage.setItem(STORAGE_KEYS.VERSION_DATA_STATE, "124");
    adoptLocalDraftVersion(change!.version);
    expect(matchesStoredScene(tab)).toBe(false);
    expect(readChangedLocalDraft()).toBeNull();
    localStorage.setItem(STORAGE_KEYS.VERSION_FILES, "124");
    adoptLocalDraftVersion(readChangedLocalDraft()!.version);
    expect(matchesStoredScene(tab)).toBe(true);
    expect(readChangedLocalDraft()).toBeNull();
  });
  it.each([
    [STORAGE_KEYS.LOCAL_DRAFT_ID, "another-draft"],
    [STORAGE_KEYS.CURRENT_SCENE_ID, "cloud"],
    [STORAGE_KEYS.CURRENT_SCENE_REVISION, "3"],
    [STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS, "bad-json"],
    [STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS, "[null]"],
    [STORAGE_KEYS.LOCAL_STORAGE_APP_STATE, "null"],
    [STORAGE_KEYS.LOCAL_STORAGE_FILES, "[]"],
    [STORAGE_KEYS.VERSION_FILES, "122"],
  ])("rejects a replaced or partial cache (%s)", (key, value) => {
    localStorage.setItem(key, value);
    expect(readChangedLocalDraft()).toBeNull();
  });
  it("assigns a new identity when a drawing is replaced", () => {
    clearCurrentSceneSessionFromStorage();
    const first = localStorage.getItem(STORAGE_KEYS.LOCAL_DRAFT_ID);
    expect(first).toBeTruthy();
    clearCurrentSceneSessionFromStorage();
    expect(localStorage.getItem(STORAGE_KEYS.LOCAL_DRAFT_ID)).not.toBe(first);
  });
});
