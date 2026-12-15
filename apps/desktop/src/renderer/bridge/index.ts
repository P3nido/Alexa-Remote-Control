import type { RemoteRelayDesktopApi } from "@remoterelay/shared";
import { createMockDesktopApi } from "./mock-bridge.js";

let fallbackApi: RemoteRelayDesktopApi | null = null;

/** window.remoteRelayDesktop when running inside Electron, otherwise a shared in-memory mock (browser dev + tests). */
export function getDesktopApi(): RemoteRelayDesktopApi {
  if (typeof window !== "undefined" && window.remoteRelayDesktop) {
    return window.remoteRelayDesktop;
  }
  fallbackApi ??= createMockDesktopApi();
  return fallbackApi;
}

export { createMockDesktopApi, type MockDesktopApi, type MockDesktopApiOptions } from "./mock-bridge.js";
