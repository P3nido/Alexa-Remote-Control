import { useEffect, useRef, useState } from "react";
import { startPoller } from "./poller.js";

export const ALEXA_POLL_INTERVAL_MS = 5000;

/** Polls `fetch` every `intervalMs` while the document is visible; returns the latest value. */
export function usePolled<T>(fetch: () => Promise<T>, initial: T, intervalMs: number = ALEXA_POLL_INTERVAL_MS): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(initial);
  const fetchRef = useRef(fetch);
  fetchRef.current = fetch;

  useEffect(
    () =>
      startPoller({
        fetch: () => fetchRef.current(),
        onValue: setValue,
        intervalMs,
        isVisible: () => typeof document === "undefined" || document.visibilityState !== "hidden",
      }),
    [intervalMs],
  );
  return [value, setValue];
}
