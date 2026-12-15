/// <reference types="vite/client" />

import type { RemoteRelayDesktopApi } from "@remoterelay/shared";

declare global {
  interface Window {
    remoteRelayDesktop?: RemoteRelayDesktopApi;
  }
}

export {};
