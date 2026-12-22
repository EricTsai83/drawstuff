// Per-tab status: only an actual scene write can clear a failed save.
type SaveIssue = "other-tab" | "failed" | null;
let issue: SaveIssue = null;
const listeners = new Set<() => void>();

export function setLocalSceneSaveIssue(next: SaveIssue): void {
  if (issue === next) return;
  issue = next;
  for (const listener of listeners) listener();
}

export const getLocalSceneSaveIssue = () => issue;
export const getServerLocalSceneSaveIssue = (): SaveIssue => null;

export function subscribeLocalSceneSaveStatus(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
