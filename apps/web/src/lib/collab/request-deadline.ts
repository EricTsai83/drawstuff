import { withRequestDeadline } from "@/lib/request-deadline";

export function withCollaborationRequestDeadline<T>(
  request: (signal: AbortSignal) => Promise<T>,
  parentSignal?: AbortSignal,
): Promise<T> {
  return withRequestDeadline(15_000, request, parentSignal);
}
