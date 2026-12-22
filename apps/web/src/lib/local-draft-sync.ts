import type {
  AppState,
  OrderedExcalidrawElement,
} from "@drawstuff/excalidraw-adapter/types";
import { OFFICIAL_SERVER_APP_STATE_KEYS } from "@drawstuff/excalidraw-adapter/codec";
import { reconcileRemoteElements } from "@drawstuff/excalidraw-adapter/reconcile";
import type { captureSceneContent } from "@/lib/scene-content";

type Draft = {
  elements: readonly OrderedExcalidrawElement[];
  appState: Partial<AppState>;
};
type Snapshot = ReturnType<typeof captureSceneContent>;
type ElementVersion = Snapshot["elements"][number];

function sameVersion(a?: ElementVersion, b?: ElementVersion) {
  return a?.version === b?.version && a?.versionNonce === b?.versionNonce;
}

/** Compare against the last shared content. Missing elements represent
 * deletions. Never let a version tie-break silently discard a local edit. */
export function mergeLocalDraft(
  base: Snapshot,
  local: Draft & { appState: AppState },
  incoming: Draft,
) {
  const localById = new Map(local.elements.map((el) => [el.id, el]));
  const remoteById = new Map(
    incoming.elements.filter((el) => !el.isDeleted).map((el) => [el.id, el]),
  );
  const before = new Map(
    base.elements.filter((el) => !el.isDeleted).map((el) => [el.id, el]),
  );
  const keep = new Set<string>();
  for (const id of new Set([...before.keys(), ...localById.keys()])) {
    const current = localById.get(id);
    const previous = before.get(id);
    const remote = remoteById.get(id);
    if (sameVersion(current, previous) || sameVersion(current, remote))
      continue;
    if (!sameVersion(remote, previous)) return null;
    keep.add(id);
  }
  const appState: Partial<AppState> = {};
  for (const key of ["name", ...OFFICIAL_SERVER_APP_STATE_KEYS] as const) {
    const previous = key === "name" ? base.name : base.appState[key];
    const current = local.appState[key];
    const remote = incoming.appState[key];
    if (remote === undefined || remote === current || remote === previous)
      continue;
    if (current !== previous) return null;
    Object.assign(appState, { [key]: remote });
  }
  const remote = [...remoteById.values()].filter((el) => !keep.has(el.id));
  // The adapter repairs fractional ordering for concurrent additions.
  const elements = keep.size
    ? reconcileRemoteElements(
        local.elements.filter((el) => keep.has(el.id)),
        remote,
        local.appState,
      )
    : remote;
  return { elements, appState };
}
