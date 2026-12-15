import {
  DESKTOP_EVENT_CHANNELS,
  DESKTOP_INVOKE_CHANNELS,
  DESKTOP_SEND_CHANNELS,
  type DesktopEventName,
  type DesktopInvokeMethod,
  type DesktopSendName,
  type RemoteRelayDesktopApi,
} from "@remoterelay/shared";

/** The slice of electron's ipcRenderer the bridge needs. */
export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
  removeListener(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
}

/** `daemonEvent` -> `onDaemonEvent` */
export function eventSubscriberName(name: string): string {
  return `on${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

/**
 * Builds window.remoteRelayDesktop generically from the three channel maps:
 * 48 invoke methods, 8 `on<Event>` subscriptions (returning an unsubscribe), 2 fire-and-forget senders.
 * The electron event object is never handed to the renderer.
 */
export function buildDesktopApi(ipcRenderer: IpcRendererLike): RemoteRelayDesktopApi {
  const api: Record<string, unknown> = {};

  for (const method of Object.keys(DESKTOP_INVOKE_CHANNELS) as DesktopInvokeMethod[]) {
    const channel = DESKTOP_INVOKE_CHANNELS[method];
    api[method] = (...args: unknown[]): Promise<unknown> => ipcRenderer.invoke(channel, ...args);
  }

  for (const name of Object.keys(DESKTOP_EVENT_CHANNELS) as DesktopEventName[]) {
    const channel = DESKTOP_EVENT_CHANNELS[name];
    api[eventSubscriberName(name)] = (handler: (payload: unknown) => void): (() => void) => {
      const listener = (_event: unknown, payload?: unknown): void => handler(payload);
      ipcRenderer.on(channel, listener);
      return () => {
        ipcRenderer.removeListener(channel, listener);
      };
    };
  }

  for (const name of Object.keys(DESKTOP_SEND_CHANNELS) as DesktopSendName[]) {
    const channel = DESKTOP_SEND_CHANNELS[name];
    api[name] = (payload: unknown): void => {
      ipcRenderer.send(channel, payload);
    };
  }

  // Keys are generated from the typed channel maps, which is what RemoteRelayDesktopApi mirrors.
  return api as unknown as RemoteRelayDesktopApi;
}
