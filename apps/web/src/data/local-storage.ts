import type {
  AppState,
  BinaryFiles,
} from "@drawstuff/excalidraw-adapter/types";
import type { OrderedExcalidrawElement } from "@drawstuff/excalidraw-adapter/types";
import { STORAGE_KEYS } from "@/config/app-constants";
import { releaseCanvasRoom } from "@/lib/collab/canvas-room-marker";

// ====== 自行實作 Excalidraw 狀態相關 helper ======

// SSR/Node 環境保護：只有在瀏覽器且存在 localStorage 才進行存取
function canUseLocalStorage(): boolean {
  try {
    return (
      typeof window !== "undefined" &&
      typeof window.localStorage !== "undefined"
    );
  } catch {
    return false;
  }
}

const SCENE_SESSION_STORAGE_KEYS = [
  STORAGE_KEYS.CURRENT_SCENE_ID,
  STORAGE_KEYS.CURRENT_SCENE_REVISION,
  STORAGE_KEYS.CURRENT_SCENE_IS_DIRTY,
  STORAGE_KEYS.CURRENT_SCENE_WORKSPACE_ID,
] as const;

const LOCAL_SCENE_STORAGE_KEYS = [
  STORAGE_KEYS.LOCAL_DRAFT_ID,
  STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS,
  STORAGE_KEYS.LOCAL_STORAGE_APP_STATE,
  STORAGE_KEYS.LOCAL_STORAGE_FILES,
  STORAGE_KEYS.VERSION_DATA_STATE,
  STORAGE_KEYS.VERSION_FILES,
  STORAGE_KEYS.SIGNED_OUT_DRAFT,
  ...SCENE_SESSION_STORAGE_KEYS,
] as const;

function getDefaultAppState(): Partial<AppState> {
  return {
    theme: "light",
    viewBackgroundColor: "#ffffff",
    gridSize: undefined,
    name: "", // 新增預設的 name 欄位
    // 可依需求補充預設值
  };
}

function clearAppStateForLocalStorage(
  appState: Partial<AppState>,
): Partial<AppState> {
  const {
    theme,
    viewBackgroundColor,
    gridSize,
    gridStep,
    gridModeEnabled,
    name,
    scrollX,
    scrollY,
    zoom,
  } = appState;
  return {
    theme,
    viewBackgroundColor,
    gridSize,
    gridStep,
    gridModeEnabled,
    name,
    scrollX,
    scrollY,
    zoom,
  };
}

function clearElementsForLocalStorage(
  elements: OrderedExcalidrawElement[],
): OrderedExcalidrawElement[] {
  // 過濾掉 isDeleted 的元素
  return Array.isArray(elements) ? elements.filter((el) => !el.isDeleted) : [];
}

export const importFromLocalStorage = () => {
  if (!canUseLocalStorage()) {
    return {
      elements: [] as OrderedExcalidrawElement[],
      appState: null as Partial<AppState> | null,
      files: {} as BinaryFiles,
    };
  }
  let savedElements: string | null = null;
  let savedState: string | null = null;
  let savedFiles: string | null = null;

  try {
    savedElements = localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS);
    savedState = localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_APP_STATE);
    savedFiles = localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_FILES);
  } catch (error: unknown) {
    // Unable to access localStorage
    console.error(error);
  }

  let elements: OrderedExcalidrawElement[] = [];
  if (savedElements) {
    try {
      elements = clearElementsForLocalStorage(
        JSON.parse(savedElements) as OrderedExcalidrawElement[],
      );
    } catch (error: unknown) {
      console.error(error);
      // Do nothing because elements array is already empty
    }
  }

  let appState: Partial<AppState> | null = null;
  if (savedState) {
    try {
      appState = {
        ...getDefaultAppState(),
        ...clearAppStateForLocalStorage(
          JSON.parse(savedState) as Partial<AppState>,
        ),
      };
    } catch (error: unknown) {
      console.error(error);
      // Do nothing because appState is already null
    }
  }

  let files: BinaryFiles = {};
  if (savedFiles) {
    try {
      files = JSON.parse(savedFiles) as BinaryFiles;
    } catch (error: unknown) {
      console.error(error);
      // Do nothing because files is already empty object
    }
  }

  return { elements, appState, files };
};

export const getElementsStorageSize = () => {
  if (!canUseLocalStorage()) return 0;
  try {
    const elements = localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS);
    const elementsSize = elements?.length ?? 0;
    return elementsSize;
  } catch (error: unknown) {
    console.error(error);
    return 0;
  }
};

export const getTotalStorageSize = () => {
  if (!canUseLocalStorage()) return 0;
  try {
    // 根據實際的 STORAGE_KEYS 配置計算
    const excalidrawKeys = [
      ...LOCAL_SCENE_STORAGE_KEYS,
      STORAGE_KEYS.LOCAL_STORAGE_THEME,
      STORAGE_KEYS.LOCAL_STORAGE_LANGUAGE,
      STORAGE_KEYS.IDB_LIBRARY,
    ];

    let totalSize = 0;

    excalidrawKeys.forEach((key) => {
      const value = localStorage.getItem(key);
      if (value) {
        // 使用 UTF-16 編碼計算（每字符 2 字節）
        const itemSize = (key.length + value.length) * 2;
        totalSize += itemSize;
      }
    });

    return totalSize;
  } catch (error: unknown) {
    console.error(error);
    return 0;
  }
};

// ====== Scene ID helpers (local-first) ======

// Two unsigned tabs can have identical (absent) IDs and revisions. Track
// the content version this tab loaded or wrote, including beforeunload.
let canvasVersion: string | null | undefined;
let draftId: string | null | undefined;
export function rememberCanvasVersion(): void {
  try {
    canvasVersion = localStorage.getItem(STORAGE_KEYS.VERSION_DATA_STATE);
    draftId = localStorage.getItem(STORAGE_KEYS.LOCAL_DRAFT_ID);
  } catch {
    canvasVersion = undefined;
    draftId = undefined;
  }
}

function matchesCanvasVersion(): boolean {
  try {
    return (
      canvasVersion === undefined ||
      (localStorage.getItem(STORAGE_KEYS.VERSION_DATA_STATE) ===
        canvasVersion &&
        localStorage.getItem(STORAGE_KEYS.LOCAL_DRAFT_ID) === draftId)
    );
  } catch {
    return false;
  }
}

/** Only a complete commit for this unbound draft can be adopted. Storage
 * events can be delayed, so always read the current values, never event.newValue. */
export function readChangedLocalDraft() {
  try {
    const version = localStorage.getItem(STORAGE_KEYS.VERSION_DATA_STATE);
    if (
      !version ||
      version === canvasVersion ||
      draftId === undefined ||
      localStorage.getItem(STORAGE_KEYS.LOCAL_DRAFT_ID) !== draftId ||
      localStorage.getItem(STORAGE_KEYS.CURRENT_SCENE_ID) !== null ||
      localStorage.getItem(STORAGE_KEYS.CURRENT_SCENE_REVISION) !== null ||
      localStorage.getItem(STORAGE_KEYS.VERSION_FILES) !== version
    )
      return null;

    const elements = JSON.parse(
      localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS) ?? "null",
    ) as OrderedExcalidrawElement[] | null;
    const appState = JSON.parse(
      localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_APP_STATE) ?? "null",
    ) as Partial<AppState> | null;
    const files = JSON.parse(
      localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_FILES) ?? "null",
    ) as BinaryFiles | null;
    if (
      !Array.isArray(elements) ||
      !elements.every(
        (el) =>
          typeof el.id === "string" &&
          typeof el.type === "string" &&
          Number.isFinite(el.version) &&
          Number.isFinite(el.versionNonce),
      ) ||
      !appState ||
      typeof appState !== "object" ||
      Array.isArray(appState) ||
      !files ||
      typeof files !== "object" ||
      Array.isArray(files) ||
      !Object.entries(files).every(
        ([id, file]) => file.id === id && typeof file.dataURL === "string",
      ) ||
      localStorage.getItem(STORAGE_KEYS.VERSION_DATA_STATE) !== version
    )
      return null;
    return { version, elements, appState, files };
  } catch {
    // Blocked storage or a malformed cache must never clear the live editor.
    return null;
  }
}

export function adoptLocalDraftVersion(version: string) {
  canvasVersion = version;
}

/** The personal cache is shared across tabs, but each open editor has its own identity. */
export function matchesStoredScene(scene: {
  id: string | undefined;
  revision: number | undefined;
}): boolean {
  return (
    scene.id === loadCurrentSceneIdFromStorage() &&
    scene.revision === loadCurrentSceneRevisionFromStorage() &&
    matchesCanvasVersion()
  );
}

export function loadCurrentSceneIdFromStorage(): string | undefined {
  if (!canUseLocalStorage()) return undefined;
  try {
    const id = localStorage.getItem(STORAGE_KEYS.CURRENT_SCENE_ID);
    return id ?? undefined;
  } catch (error: unknown) {
    console.error(error);
    return undefined;
  }
}

export function saveCurrentSceneIdToStorage(id: string): void {
  if (!canUseLocalStorage()) return;
  try {
    // Deliberately does NOT touch the collaboration canvas claim. Writing a scene
    // id is not the same event as replacing the canvas: a guest in a room has no
    // scene id at all, so its first cloud save arrives here with a brand-new id
    // while the canvas is unchanged. Releasing on that would silently stop the
    // guest's room sync mid-session. The claim is released where the canvas is
    // actually swapped — see `clearCurrentSceneSessionFromStorage` and
    // `use-apply-remote-scene.ts`.
    localStorage.setItem(STORAGE_KEYS.CURRENT_SCENE_ID, id);
  } catch (error: unknown) {
    console.error(error);
  }
}

/** Clear all scene-session keys (ID + revision + dirty + workspaceId) at once. */
export function clearCurrentSceneSessionFromStorage(): void {
  if (!canUseLocalStorage()) return;
  try {
    // Starting a new scene, or leaving one, does replace (or repurpose) the
    // canvas, so the room's claim on it ends here — in the same synchronous block
    // as the storage write, which is what the session's `canSyncScene` reads.
    releaseCanvasRoom();
    for (const key of SCENE_SESSION_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
    // A new drawing or accepted shared link is a separate draft, even when
    // neither tab has a cloud scene ID. Existing installations start at null.
    const nextDraftId = crypto.randomUUID();
    localStorage.setItem(STORAGE_KEYS.LOCAL_DRAFT_ID, nextDraftId);
    draftId = nextDraftId;
  } catch (error: unknown) {
    console.error(error);
  }
}

/**
 * Removes every browser-persisted value that can disclose or restore the
 * current canvas. User preferences and the separately user-scoped library are
 * deliberately preserved.
 */
export function clearLocalSceneStorage(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEYS.PERSONAL_DRAFT_BEFORE_ROOM);
  } catch {
    /* storage may be unavailable */
  }
  // The collaboration claim lives in sessionStorage and must be released even
  // when localStorage is unavailable.
  releaseCanvasRoom();
  if (!canUseLocalStorage()) return;
  try {
    for (const key of LOCAL_SCENE_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
    rememberCanvasVersion();
  } catch (error: unknown) {
    console.error(error);
  }
}

/**
 * Drops the cached canvas content (not the scene session). Used when a scene
 * replaced the canvas but could not be cached: the old content must not be
 * restored on reload under the new scene's identity.
 */
export function clearLocalSceneContent(): void {
  if (!canUseLocalStorage()) return;
  try {
    for (const key of [
      STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS,
      STORAGE_KEYS.LOCAL_STORAGE_APP_STATE,
      STORAGE_KEYS.LOCAL_STORAGE_FILES,
      STORAGE_KEYS.VERSION_DATA_STATE,
      STORAGE_KEYS.VERSION_FILES,
    ]) {
      localStorage.removeItem(key);
    }
    rememberCanvasVersion();
  } catch (error: unknown) {
    console.error(error);
  }
}

export function loadCurrentSceneRevisionFromStorage(): number | undefined {
  if (!canUseLocalStorage()) return undefined;
  try {
    const rawRevision = localStorage.getItem(
      STORAGE_KEYS.CURRENT_SCENE_REVISION,
    );
    if (!rawRevision) return undefined;
    const revision = Number(rawRevision);
    return Number.isInteger(revision) && revision > 0 ? revision : undefined;
  } catch (error: unknown) {
    console.error(error);
    return undefined;
  }
}

export function saveCurrentSceneRevisionToStorage(revision: number): void {
  if (!canUseLocalStorage()) return;
  try {
    localStorage.setItem(
      STORAGE_KEYS.CURRENT_SCENE_REVISION,
      revision.toString(),
    );
  } catch (error: unknown) {
    console.error(error);
  }
}

export function clearCurrentSceneRevisionFromStorage(): void {
  if (!canUseLocalStorage()) return;
  try {
    localStorage.removeItem(STORAGE_KEYS.CURRENT_SCENE_REVISION);
  } catch (error: unknown) {
    console.error(error);
  }
}

export function loadCurrentSceneDirtyFromStorage(): boolean {
  if (!canUseLocalStorage()) return false;
  try {
    return localStorage.getItem(STORAGE_KEYS.CURRENT_SCENE_IS_DIRTY) === "true";
  } catch (error: unknown) {
    console.error(error);
    return false;
  }
}

export function saveCurrentSceneDirtyToStorage(isDirty: boolean): void {
  if (!canUseLocalStorage()) return;
  try {
    localStorage.setItem(
      STORAGE_KEYS.CURRENT_SCENE_IS_DIRTY,
      isDirty ? "true" : "false",
    );
  } catch (error: unknown) {
    console.error(error);
  }
}

// ====== Scene Workspace ID helpers ======

export function loadCurrentSceneWorkspaceIdFromStorage(): string | undefined {
  if (!canUseLocalStorage()) return undefined;
  try {
    const id = localStorage.getItem(STORAGE_KEYS.CURRENT_SCENE_WORKSPACE_ID);
    return id ?? undefined;
  } catch (error: unknown) {
    console.error(error);
    return undefined;
  }
}

export function saveCurrentSceneWorkspaceIdToStorage(id: string): void {
  if (!canUseLocalStorage()) return;
  try {
    localStorage.setItem(STORAGE_KEYS.CURRENT_SCENE_WORKSPACE_ID, id);
  } catch (error: unknown) {
    console.error(error);
  }
}

// ====== Signed-out draft marker ======

/**
 * A canvas left detached by a signed-out session. `detachedFrom` names the
 * cloud scene it was bound to (null when it never was); `elementIds` are the
 * elements it held then, identifying the draft independently of its name;
 * `kept` records that the user chose to keep editing it unsaved after signing
 * back in.
 */
export type SignedOutDraftMarker = {
  detachedFrom: string | null;
  kept: boolean;
  elementIds: string[];
};

export function readSignedOutDraftMarker(): SignedOutDraftMarker | null {
  if (!canUseLocalStorage()) return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SIGNED_OUT_DRAFT);
    if (raw === null) return null;
    // Markers written before the scene name was recorded.
    if (raw === "true")
      return { detachedFrom: null, kept: false, elementIds: [] };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { detachedFrom, kept, elementIds } = parsed as Record<
      string,
      unknown
    >;
    return {
      detachedFrom:
        typeof detachedFrom === "string" && detachedFrom ? detachedFrom : null,
      kept: kept === true,
      elementIds: Array.isArray(elementIds)
        ? elementIds.filter((id): id is string => typeof id === "string")
        : [],
    };
  } catch (error: unknown) {
    console.error(error);
    return null;
  }
}

export function writeSignedOutDraftMarker(
  marker: SignedOutDraftMarker | null,
): void {
  if (!canUseLocalStorage()) return;
  try {
    if (marker)
      localStorage.setItem(
        STORAGE_KEYS.SIGNED_OUT_DRAFT,
        JSON.stringify(marker),
      );
    else localStorage.removeItem(STORAGE_KEYS.SIGNED_OUT_DRAFT);
  } catch (error: unknown) {
    console.error(error);
  }
}
