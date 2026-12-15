import { useCallback, useEffect, useRef, useState } from "react";
import type { BootstrapSnapshot, DesktopConfigDraft, RemoteRelayDesktopApi } from "@remoterelay/shared";

export interface BootstrapState {
  snapshot: BootstrapSnapshot | null;
  error: string | null;
  refresh: () => Promise<void>;
  saveDraft: (draft: DesktopConfigDraft) => Promise<boolean>;
}

const REFRESH_EVENT_PREFIXES = ["AUTH_", "ALEXA_MQTT_", "ALEXA_PROVISIONING_", "CLOUD_SYNC_"] as const;

/** Loads the bootstrap snapshot and keeps it current from push events. */
export function useBootstrap(api: RemoteRelayDesktopApi): BootstrapState {
  const [snapshot, setSnapshot] = useState<BootstrapSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = await api.getBootstrapSnapshot();
      if (alive.current) {
        setSnapshot(next);
        setError(null);
      }
    } catch (cause) {
      if (alive.current) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    }
  }, [api]);

  const saveDraft = useCallback(
    async (draft: DesktopConfigDraft): Promise<boolean> => {
      try {
        const result = await api.saveConfig(draft);
        await refresh();
        return result.ok;
      } catch {
        return false;
      }
    },
    [api, refresh],
  );

  useEffect(() => {
    alive.current = true;
    void refresh();
    const unsubscribers = [
      api.onServiceConnectionStateChanged((serviceConnection) => {
        setSnapshot((current) => (current ? { ...current, serviceConnection } : current));
      }),
      api.onAppUpdateStateChanged((appUpdate) => {
        setSnapshot((current) => (current ? { ...current, appUpdate } : current));
      }),
      api.onDaemonEvent((event) => {
        if (REFRESH_EVENT_PREFIXES.some((prefix) => event.type.startsWith(prefix))) {
          void refresh();
        }
      }),
    ];
    return () => {
      alive.current = false;
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
    };
  }, [api, refresh]);

  return { snapshot, error, refresh, saveDraft };
}
