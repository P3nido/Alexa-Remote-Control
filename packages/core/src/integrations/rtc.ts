import type { RtcAnswer, RtcSessionHandler } from "@remoterelay/shared";

/**
 * Returns a syntactically valid recvonly -> sendonly SDP answer without opening any media.
 * Real WebRTC termination lives in the desktop renderer; this is the fallback/test double.
 */
export class StubRtcSessionHandler implements RtcSessionHandler {
  async handleOffer(request: { sessionId: string; cameraId: string; sdp: string }): Promise<RtcAnswer> {
    const lines = [
      "v=0",
      `o=- ${Date.now()} 2 IN IP4 127.0.0.1`,
      "s=-",
      "t=0 0",
      "a=group:BUNDLE 0",
      "m=video 9 UDP/TLS/RTP/SAVPF 96",
      "c=IN IP4 0.0.0.0",
      "a=mid:0",
      "a=sendonly",
      "a=rtcp-mux",
      "a=rtpmap:96 VP8/90000",
      "a=ice-ufrag:stub",
      "a=ice-pwd:stubstubstubstubstubstub",
      "a=fingerprint:sha-256 00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00",
      "a=setup:passive",
      "a=x-remoterelay-stub",
      `a=x-remoterelay-session:${request.sessionId.replace(/[^A-Za-z0-9._-]/g, "_")}`,
    ];
    return { format: "SDP", value: `${lines.join("\r\n")}\r\n` };
  }
}
