import { useEffect, useRef } from "react";
import { toast } from "sonner";
import {
  getLocalScenePersistenceGeneration,
  isLocalScenePersistencePaused,
} from "@/data/local-scene-persistence";
import { api } from "@/trpc/react";
import type { ParsedSharedSceneHash } from "@/lib/shared-scene-link";
import { withRequestDeadline } from "@/lib/request-deadline";
import { decompressData } from "@/lib/encode";
import { useAppI18n } from "@/hooks/use-app-i18n";
import type {
  DataURL,
  BinaryFileData,
  ExcalidrawImperativeAPI,
} from "@drawstuff/excalidraw-adapter/types";

type PendingFile = {
  url: string;
  attempts: number;
  nextRetryAt: number;
  notified: boolean;
};

type DecompressedMetadata = Pick<
  BinaryFileData,
  "id" | "mimeType" | "created" | "lastRetrieved"
>;

const FILE_TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;
const MAX_CONCURRENT_DOWNLOADS = 4;
const BASE_DELAY_MS = 1000;
const JITTER_MS = 250;

export function useFetchAndInjectSharedSceneFiles(
  excalidrawAPI: ExcalidrawImperativeAPI | null,
  shareHashParams: ParsedSharedSceneHash | null,
) {
  const { t } = useAppI18n();
  // Read at notification time so a language switch does not restart loading.
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const filesBySharedSceneIdQuery =
    api.sharedScene.getFileRecordsBySharedSceneId.useQuery(
      { sharedSceneId: shareHashParams?.id ?? "" },
      { enabled: !!shareHashParams?.id },
    );
  const files = filesBySharedSceneIdQuery.data?.files;
  const pendingRef = useRef(new Map<string, PendingFile>());

  useEffect(() => {
    if (!excalidrawAPI || !shareHashParams || !files) return;
    const api = excalidrawAPI;
    const decryptionKey = shareHashParams.key;
    const generation = getLocalScenePersistenceGeneration();
    const controller = new AbortController();
    const { signal } = controller;
    const stopped = () =>
      signal.aborted ||
      isLocalScenePersistencePaused() ||
      getLocalScenePersistenceGeneration() !== generation;
    const decoder = new TextDecoder();
    let timer: ReturnType<typeof setTimeout> | undefined;

    // Keep the backoff only for records still present at the same URL. The
    // timer and the workers always draw from exactly the same set of ids.
    const pending = new Map<string, PendingFile>();
    for (const { excalidrawFileId, url } of files) {
      const previous = pendingRef.current.get(excalidrawFileId);
      pending.set(
        excalidrawFileId,
        previous?.url === url
          ? previous
          : { url, attempts: 0, nextRetryAt: 0, notified: false },
      );
    }
    pendingRef.current = pending;

    async function load() {
      if (stopped()) return;
      const existing = api.getFiles();
      const now = Date.now();
      const targets: [string, PendingFile][] = [];
      for (const [id, file] of pending) {
        if (Object.hasOwn(existing, id)) {
          pending.delete(id);
        } else if (file.attempts < MAX_ATTEMPTS && file.nextRetryAt <= now) {
          targets.push([id, file]);
        }
      }

      const loaded: BinaryFileData[] = [];
      const queue = targets.values();
      async function worker() {
        for (const [id, file] of queue) {
          if (stopped()) return;
          try {
            const bytes = await withRequestDeadline(
              FILE_TIMEOUT_MS,
              async (requestSignal) => {
                const response = await fetch(file.url, {
                  signal: requestSignal,
                });
                if (!response.ok) throw new Error("File download failed");
                return new Uint8Array(await response.arrayBuffer());
              },
              signal,
            );
            if (stopped()) return;
            const { metadata, data } =
              await decompressData<DecompressedMetadata>(bytes, {
                decryptionKey,
              });
            if (stopped()) return;

            // The record is authoritative. A mismatched payload would draw
            // a different image at this id, and retrying cannot repair it.
            const dataURL = decoder.decode(data);
            if (metadata.id !== id || !dataURL.startsWith("data:")) {
              file.attempts = MAX_ATTEMPTS;
              continue;
            }
            loaded.push({
              id: metadata.id,
              dataURL: dataURL as DataURL,
              mimeType: metadata.mimeType,
              created: metadata.created,
              lastRetrieved: metadata.lastRetrieved,
            });
            pending.delete(id);
          } catch {
            if (stopped()) return;
            file.attempts += 1;
            file.nextRetryAt =
              Date.now() +
              BASE_DELAY_MS * 2 ** (file.attempts - 1) +
              Math.floor(Math.random() * JITTER_MS);
          }
        }
      }

      await Promise.all(
        Array.from(
          { length: Math.min(MAX_CONCURRENT_DOWNLOADS, targets.length) },
          worker,
        ),
      );
      if (stopped()) return;
      const current = api.getFiles();
      const toAdd = loaded.filter((file) => !current[file.id]);
      if (toAdd.length) api.addFiles(toAdd);

      let nextAt = Infinity;
      for (const file of pending.values()) {
        if (file.attempts < MAX_ATTEMPTS) {
          nextAt = Math.min(nextAt, file.nextRetryAt);
        }
      }
      if (nextAt < Infinity) {
        timer = setTimeout(() => void load(), Math.max(0, nextAt - Date.now()));
        return;
      }

      let count = 0;
      for (const file of pending.values()) {
        if (file.notified) continue;
        file.notified = true;
        count++;
      }
      if (count) {
        toast.error(
          tRef.current("errors.sharedFilesDownloadFailed", { count }),
        );
      }
    }

    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [excalidrawAPI, shareHashParams, files]);

  return { shareHashParams, filesBySharedSceneIdQuery };
}
