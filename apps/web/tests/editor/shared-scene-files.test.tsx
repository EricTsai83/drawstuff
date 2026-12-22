// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  BinaryFileData,
  ExcalidrawImperativeAPI,
} from "@drawstuff/excalidraw-adapter/types";
import {
  pauseLocalScenePersistence,
  resumeLocalScenePersistence,
} from "@/data/local-scene-persistence";
import { useFetchAndInjectSharedSceneFiles } from "@/hooks/excalidraw/use-fetch-and-inject-shared-scene-files";

const record = (id: string, url = id) => ({ excalidrawFileId: id, url });
let files: ReturnType<typeof record>[];
const notify = vi.fn<(count: number) => void>();
vi.mock("sonner", () => ({
  toast: { error: (count: number) => notify(count) },
}));
vi.mock("@/hooks/use-app-i18n", () => ({
  useAppI18n: () => ({
    t: (_key: string, params: { count: number }) => params.count,
  }),
}));
vi.mock("@/trpc/react", () => ({
  api: {
    sharedScene: {
      getFileRecordsBySharedSceneId: {
        useQuery: () => ({ data: { files } }),
      },
    },
  },
}));
vi.mock("@/lib/encode", () => ({
  decompressData: async (bytes: Uint8Array) => ({
    metadata: { id: new TextDecoder().decode(bytes), mimeType: "image/png" },
    data: new TextEncoder().encode("data:image/png;base64,AAAA"),
  }),
}));

const download = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
let root: Root;
let existing: Record<string, BinaryFileData>;
const addFiles = vi.fn((batch: BinaryFileData[]) => {
  for (const file of batch) existing[file.id] = file;
});
const editor = {
  getFiles: () => existing,
  addFiles,
} as unknown as ExcalidrawImperativeAPI;

const share = { id: "scene", key: "key" };
function Probe({ accepted = true }: { accepted?: boolean }) {
  useFetchAndInjectSharedSceneFiles(editor, accepted ? share : null);
  return null;
}

async function render(...records: typeof files) {
  files = records;
  await act(async () => root.render(<Probe />));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  window.location.hash = "#json=scene,key";
  existing = {};
  addFiles.mockClear();
  notify.mockClear();
  download.mockReset().mockImplementation(async (id) => new Response(id));
  vi.stubGlobal("fetch", download);
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  resumeLocalScenePersistence("collaboration-canvas");
});

it("leaves the current canvas untouched while an import is undecided or declined", async () => {
  files = [record("other")];
  await act(async () => root.render(<Probe accepted={false} />));
  expect(download).not.toHaveBeenCalled();
  expect(addFiles).not.toHaveBeenCalled();
});

it("only retries failed ids, keeping backoff across record refreshes", async () => {
  existing.cached = { id: "cached" } as BinaryFileData;
  download.mockImplementation(async (id) =>
    id === "bad" ? new Response(null, { status: 503 }) : new Response(id),
  );
  const records = [record("cached"), record("ok"), record("ok"), record("bad")];
  await render(...records);
  expect(Object.keys(existing)).toEqual(["cached", "ok"]);
  await vi.advanceTimersByTimeAsync(500);
  await render(...records);
  await vi.advanceTimersByTimeAsync(499);
  expect(download).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(download).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(2000);
  expect(notify).toHaveBeenCalledExactlyOnceWith(1);
  await render(...records);
  await vi.advanceTimersByTimeAsync(10000);
  expect(download.mock.calls.map(([id]) => id)).toEqual([
    "ok",
    "bad",
    "bad",
    "bad",
  ]);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(addFiles).toHaveBeenCalledTimes(1);
});

it("drops deadlines for removed and replaced URLs", async () => {
  download
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new Error("offline"));
  await render(record("gone"), record("ok", "expired"));
  expect(vi.getTimerCount()).toBe(1);
  await render(record("ok"));
  expect(vi.getTimerCount()).toBe(0);
  expect(Object.keys(existing)).toEqual(["ok"]);
  expect(notify).not.toHaveBeenCalled();
});

it("rejects mismatched ids without retry and reports once after transient failures recover", async () => {
  download
    .mockResolvedValueOnce(new Response("wrong"))
    .mockRejectedValueOnce(new Error("offline"));
  await render(record("first"), record("second"));
  expect(notify).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(Object.keys(existing)).toEqual(["second"]);
  expect(download).toHaveBeenCalledTimes(3);
  expect(notify).toHaveBeenCalledExactlyOnceWith(1);
});

it("bounds downloads and stops queued work and late results when the list clears", async () => {
  const finish: (() => void)[] = [];
  download.mockImplementation(
    (id) =>
      new Promise((resolve) => {
        finish.push(() => resolve(new Response(id)));
      }),
  );
  await render(...Array.from({ length: 10 }, (_, n) => record(String(n))));
  expect(download).toHaveBeenCalledTimes(4);
  finish[0]?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(download).toHaveBeenCalledTimes(5);
  await render();
  expect(download.mock.calls.every(([, init]) => init.signal?.aborted)).toBe(
    true,
  );
  for (const resolve of finish) resolve();
  await vi.advanceTimersByTimeAsync(10000);
  expect(download).toHaveBeenCalledTimes(5);
  expect(addFiles).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});

it("stops retries after a collaboration session takes over the canvas", async () => {
  download.mockRejectedValueOnce(new Error("offline"));
  await render(record("file"));
  pauseLocalScenePersistence("collaboration-canvas");
  resumeLocalScenePersistence("collaboration-canvas");
  await vi.advanceTimersByTimeAsync(1000);
  expect(download).toHaveBeenCalledTimes(1);
  expect(addFiles).not.toHaveBeenCalled();
});

it("retries a stalled response body without losing the other downloads", async () => {
  const stalled = new Response("slow");
  vi.spyOn(stalled, "arrayBuffer").mockImplementation(
    () => new Promise(() => undefined),
  );
  download.mockResolvedValueOnce(stalled);
  await render(record("slow"), record("ready"));
  await vi.advanceTimersByTimeAsync(15000);
  expect(download.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  expect(Object.keys(existing)).toEqual(["ready"]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(Object.keys(existing)).toEqual(["ready", "slow"]);
  expect(download).toHaveBeenCalledTimes(3);
  expect(notify).not.toHaveBeenCalled();
});
