// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "@/config/app-constants";
import { createInitialDataPromise } from "@/lib/excalidraw";
import { setOverwriteConfirmHandler } from "@/lib/initialize-scene";
import { importDataFromBackend } from "@/lib/import-data-from-db";
import { collabRectangle } from "../support/collab-scene-fixtures";

vi.mock("@/lib/import-data-from-db", () => ({
  importDataFromBackend: vi.fn(),
}));
const startFiles = vi.fn();
const load = vi.mocked(importDataFromBackend);
beforeEach(() => {
  window.history.replaceState({}, "", "/#json=shared,key");
  localStorage.setItem(
    STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS,
    JSON.stringify([collabRectangle({ id: "local" })]),
  );
  localStorage.setItem(STORAGE_KEYS.CURRENT_SCENE_ID, "owned");
  localStorage.setItem(STORAGE_KEYS.CURRENT_SCENE_REVISION, "2");
  setOverwriteConfirmHandler(async () => true);
});
afterEach(() => {
  localStorage.clear();
  window.history.replaceState({}, "", "/");
  setOverwriteConfirmHandler(null);
  vi.clearAllMocks();
});
it("keeps the original canvas and identity when the link fails to load", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  load.mockRejectedValueOnce(new Error("unavailable"));
  const result = await createInitialDataPromise(startFiles);
  expect(result?.elements?.[0]?.id).toBe("local");
  expect(localStorage.getItem(STORAGE_KEYS.CURRENT_SCENE_ID)).toBe("owned");
  expect(localStorage.getItem(STORAGE_KEYS.CURRENT_SCENE_REVISION)).toBe("2");
  expect(startFiles).not.toHaveBeenCalled();
});
it("does not load a declined share or its images", async () => {
  setOverwriteConfirmHandler(async () => false);
  const result = await createInitialDataPromise(startFiles);
  expect(result?.elements?.[0]?.id).toBe("local");
  expect(load).not.toHaveBeenCalled();
  expect(startFiles).not.toHaveBeenCalled();
  expect(localStorage.getItem(STORAGE_KEYS.CURRENT_SCENE_ID)).toBe("owned");
});
it("detaches an accepted share before enabling its images", async () => {
  load.mockResolvedValueOnce({
    elements: [collabRectangle({ id: "imported" })],
  });
  const result = await createInitialDataPromise(startFiles);
  expect(result?.elements?.[0]?.id).toBe("imported");
  expect(localStorage.getItem(STORAGE_KEYS.CURRENT_SCENE_ID)).toBeNull();
  expect(startFiles).toHaveBeenCalledExactlyOnceWith({
    id: "shared",
    key: "key",
  });
});
