import { useCallback, useRef } from "react";

export function useDebounce<T extends (...args: never[]) => void>(
  fn: T,
  delay: number,
) {
  const pending = useRef<{
    timer: ReturnType<typeof setTimeout>;
    run: () => void;
  } | null>(null);

  const cancel = useCallback(() => {
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = null;
  }, []);

  const flush = useCallback(() => {
    const job = pending.current;
    if (!job) return;
    cancel();
    job.run();
  }, [cancel]);

  const debouncedFn = useCallback(
    (...args: Parameters<T>) => {
      cancel();
      pending.current = {
        timer: setTimeout(flush, delay),
        run: () => fn(...args),
      };
    },
    [fn, delay, cancel, flush],
  );

  return [debouncedFn, cancel, flush] as const;
}
