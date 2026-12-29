export const SCENE_DATA_MAX_LENGTH = 5 * 1024 * 1024;
export const MAX_DECOMPRESSED_SCENE_BYTES = SCENE_DATA_MAX_LENGTH * 32;
export const FILE_UPLOAD_MAX_BYTES = 3 * 1024 * 1024; // 3 MiB

/**
 * 已發布場景的渲染成品（單份 SVG）上限。成品把場景圖片以 data URL 內嵌（見
 * docs/system-design/render-once-serve-many.md），多張大圖的場景可能達數 MB；任一成品超過約 2 MB 時要重新評估改為外部引用。
 */
export const PUBLISHED_ARTIFACT_MAX_BYTES = 16 * 1024 * 1024; // 16 MiB

export const STORAGE_KEYS = {
  LOCAL_STORAGE_ELEMENTS: "excalidraw",
  LOCAL_STORAGE_APP_STATE: "excalidraw-state",
  LOCAL_STORAGE_THEME: "theme",
  LOCAL_DRAFT_ID: "drawstuff-local-draft-id",
  VERSION_DATA_STATE: "version-dataState",
  VERSION_FILES: "version-files",
  LOCAL_STORAGE_FILES: "excalidraw-files",
  IDB_LIBRARY: "excalidraw-library",
  LOCAL_STORAGE_LANGUAGE: "i18nextLng",
  CURRENT_SCENE_ID: "excalidraw-current-scene-id",
  CURRENT_SCENE_REVISION: "excalidraw-current-scene-revision",
  CURRENT_SCENE_IS_DIRTY: "excalidraw-current-scene-is-dirty",
  CURRENT_SCENE_WORKSPACE_ID: "excalidraw-current-scene-workspace-id",
  /** Room whose scene the on-screen canvas currently is; see canvas-room-marker. */
  PERSONAL_DRAFT_BEFORE_ROOM: "drawstuff-personal-draft-before-room",
  COLLAB_CANVAS_ROOM_ID: "excalidraw-collab-canvas-room-id",
  /** Set while signed out: the canvas belongs to no cloud scene; see use-signed-out-draft. */
  SIGNED_OUT_DRAFT: "drawstuff-signed-out-draft",
} as const;

// storage warning
export const STORAGE_MAX_CAPACITY = 4.5 * 1024 * 1024; // 4.5MB
export const SCENE_FILE_IMPORT_MAX_BYTES = 2 * 1024 * 1024;

// excalidraw constants
export const ENCRYPTION_KEY_BITS = 128;

export const IMAGE_MIME_TYPES = {
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  avif: "image/avif",
  jfif: "image/jfif",
} as const;

export const MIME_TYPES = {
  text: "text/plain",
  html: "text/html",
  json: "application/json",
  // excalidraw data
  excalidraw: "application/vnd.excalidraw+json",
  excalidrawlib: "application/vnd.excalidrawlib+json",
  // image-encoded excalidraw data
  "excalidraw.svg": "image/svg+xml",
  "excalidraw.png": "image/png",
  // binary
  binary: "application/octet-stream",
  // image
  ...IMAGE_MIME_TYPES,
} as const;
