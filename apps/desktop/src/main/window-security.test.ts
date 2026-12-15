import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildMainWindowOptions, decideWindowOpen, isAppUrl } from "./window-security.js";
import { createTrayIconPng } from "./tray-icon.js";
import { externalLinks, isSafeExternalUrl } from "./links.js";

describe("buildMainWindowOptions", () => {
  it("applies the required security flags", () => {
    const options = buildMainWindowOptions({ preloadPath: "/app/dist/preload/preload.cjs" });
    expect(options.webPreferences).toMatchObject({
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      preload: "/app/dist/preload/preload.cjs",
    });
    expect(options.show).toBe(false);
  });
});

describe("isAppUrl", () => {
  const rendererDir = path.resolve("/app/dist/renderer");
  it("accepts only the dev server origin in dev", () => {
    const options = { devServerUrl: "http://localhost:5173/", rendererDir };
    expect(isAppUrl("http://localhost:5173/#/x", options)).toBe(true);
    expect(isAppUrl("http://localhost:5174/", options)).toBe(false);
    expect(isAppUrl("https://evil.example/", options)).toBe(false);
  });
  it("accepts only files inside the renderer dir when packaged", () => {
    const inside = new URL(`file:///${path.join(rendererDir, "index.html").replace(/\\/g, "/").replace(/^\//, "")}`).href;
    const outside = new URL(`file:///${path.resolve("/etc/passwd").replace(/\\/g, "/").replace(/^\//, "")}`).href;
    expect(isAppUrl(inside, { rendererDir })).toBe(true);
    expect(isAppUrl(outside, { rendererDir })).toBe(false);
    expect(isAppUrl("http://localhost:5173/", { rendererDir })).toBe(false);
    expect(isAppUrl("not a url", { rendererDir })).toBe(false);
  });
});

describe("window open + external links", () => {
  it("always denies window.open and only allows http(s) externally", () => {
    expect(decideWindowOpen("https://example.com")).toEqual({ action: "deny", openExternally: true });
    expect(decideWindowOpen("file:///c:/windows/system32/calc.exe")).toEqual({ action: "deny", openExternally: false });
    expect(decideWindowOpen("javascript:alert(1)")).toEqual({ action: "deny", openExternally: false });
  });

  it("builds the documented link targets", () => {
    expect(externalLinks.billing("http://127.0.0.1:8790/")).toBe("http://127.0.0.1:8790/billing");
    expect(externalLinks.pricing("http://x")).toBe("http://x/pricing");
    expect(externalLinks.legal("http://x", "privacy policy")).toBe("http://x/legal#privacy%20policy");
    expect(externalLinks.legal("http://x")).toBe("http://x/legal");
    expect(externalLinks.mobileApp("http://x", "ios")).toBe("http://x/apps/ios");
    expect(isSafeExternalUrl("ms-settings:privacy-webcam")).toBe(false);
  });
});

describe("createTrayIconPng", () => {
  it("produces a PNG with the right signature and dimensions", () => {
    const png = createTrayIconPng(16);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(png.readUInt32BE(16)).toBe(16);
    expect(png.readUInt32BE(20)).toBe(16);
    expect(png.subarray(png.length - 8, png.length - 4).toString("ascii")).toBe("IEND");
  });
});
