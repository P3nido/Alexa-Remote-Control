import { useEffect } from "react";
import type { RemoteRelayDesktopApi } from "@remoterelay/shared";
import { createAlexaRtcBridge } from "./alexa-rtc-bridge.js";
import { createBrowserPeerFactory, type RtcPeerFactory } from "./peer-factory.js";

export { createAlexaRtcBridge, RTC_DIAGNOSTIC_TYPES, RTC_ERROR_CODES } from "./alexa-rtc-bridge.js";
export type { AlexaRtcBridge, AlexaRtcBridgeOptions, RtcBridgeApi } from "./alexa-rtc-bridge.js";
export { createBrowserPeerFactory } from "./peer-factory.js";
export type { RtcPeerFactory, RtcPeer, RtcMedia, MediaRequest } from "./peer-factory.js";
export { preferCodec } from "./codecs.js";

/** Mounts the Alexa WebRTC bridge for the lifetime of the component (a factory can be injected for tests). */
export function useAlexaRtcBridge(api: RemoteRelayDesktopApi, factory?: RtcPeerFactory): void {
  useEffect(() => {
    const bridge = createAlexaRtcBridge({ api, factory: factory ?? createBrowserPeerFactory() });
    return bridge.start();
  }, [api, factory]);
}
