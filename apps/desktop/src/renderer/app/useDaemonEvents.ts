import { useEffect, useState } from "react";
import type { DaemonEvent, RemoteRelayDesktopApi } from "@remoterelay/shared";

/** Newest-first rolling list of daemon events (history + live). */
export function useDaemonEvents(api: RemoteRelayDesktopApi, limit = 30): DaemonEvent[] {
  const [events, setEvents] = useState<DaemonEvent[]>([]);
  useEffect(() => {
    let alive = true;
    void api.getDaemonEventHistory().then((history) => {
      if (alive) {
        setEvents((current) => mergeEvents(current, history, limit));
      }
    });
    const unsubscribe = api.onDaemonEvent((event) => {
      setEvents((current) => mergeEvents(current, [event], limit));
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [api, limit]);
  return events;
}

/** Merges by id, sorts newest first, caps length. Exported for tests. */
export function mergeEvents(current: readonly DaemonEvent[], incoming: readonly DaemonEvent[], limit: number): DaemonEvent[] {
  const byId = new Map<string, DaemonEvent>();
  for (const event of [...current, ...incoming]) {
    byId.set(event.id, event);
  }
  return [...byId.values()].sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, limit);
}
