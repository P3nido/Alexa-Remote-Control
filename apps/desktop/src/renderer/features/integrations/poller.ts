export interface PollerTimers {
  setInterval: (handler: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
}

export interface PollerOptions<T> {
  fetch: () => Promise<T>;
  onValue: (value: T) => void;
  intervalMs: number;
  /** Polling pauses while this returns false (e.g. hidden window). Defaults to always visible. */
  isVisible?: () => boolean;
  timers?: PollerTimers;
}

const defaultTimers: PollerTimers = {
  setInterval: (handler, ms) => setInterval(handler, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

/** Fetches once immediately, then every `intervalMs` while visible. Overlapping requests are skipped. */
export function startPoller<T>(options: PollerOptions<T>): () => void {
  const timers = options.timers ?? defaultTimers;
  const isVisible = options.isVisible ?? (() => true);
  let stopped = false;
  let inFlight = false;

  const tick = async () => {
    if (stopped || inFlight || !isVisible()) {
      return;
    }
    inFlight = true;
    try {
      const value = await options.fetch();
      if (!stopped) {
        options.onValue(value);
      }
    } catch {
      /* transient failure: keep the last value and try again on the next tick */
    } finally {
      inFlight = false;
    }
  };

  void tick();
  const handle = timers.setInterval(() => void tick(), options.intervalMs);
  return () => {
    stopped = true;
    timers.clearInterval(handle);
  };
}
