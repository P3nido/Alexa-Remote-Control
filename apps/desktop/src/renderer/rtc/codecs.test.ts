import { describe, expect, it } from "vitest";
import { preferCodec } from "./codecs.js";

describe("preferCodec", () => {
  it("moves H264 first and keeps relative order otherwise", () => {
    const codecs = [
      { mimeType: "video/VP8", id: 1 },
      { mimeType: "video/h264", id: 2 },
      { mimeType: "video/VP9", id: 3 },
      { mimeType: "video/H264", id: 4 },
    ];
    expect(preferCodec(codecs, "video/H264").map((codec) => codec.id)).toEqual([2, 4, 1, 3]);
  });

  it("is a no-op without matches and does not mutate the input", () => {
    const codecs = [{ mimeType: "video/VP8" }, { mimeType: "video/VP9" }];
    const result = preferCodec(codecs, "video/H264");
    expect(result).toEqual(codecs);
    expect(result).not.toBe(codecs);
  });
});
