/** A lost HTTP response must end in unconfirmed state, not an eternal spinner. */
export async function withRequestDeadline<T>(
  timeoutMs: number,
  request: (signal: AbortSignal) => Promise<T>,
  parentSignal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const signal = parentSignal
    ? AbortSignal.any([parentSignal, controller.signal])
    : controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Request timed out"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([request(signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
