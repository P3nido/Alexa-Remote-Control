import path from "node:path";
import { isSafeExternalUrl } from "./links.js";

/** Subset of BrowserWindowConstructorOptions we set (kept structural so it is testable without Electron). */
export interface MainWindowOptions {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  show: boolean;
  title: string;
  autoHideMenuBar: boolean;
  backgroundColor: string;
  webPreferences: {
    preload: string;
    contextIsolation: true;
    sandbox: true;
    nodeIntegration: false;
    webSecurity: true;
    allowRunningInsecureContent: false;
    spellcheck: false;
  };
}

export function buildMainWindowOptions(input: { preloadPath: string }): MainWindowOptions {
  return {
    width: 1080,
    height: 760,
    minWidth: 860,
    minHeight: 600,
    show: false,
    title: "RemoteRelay",
    autoHideMenuBar: true,
    backgroundColor: "#0b0f14",
    webPreferences: {
      preload: input.preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  };
}

/** Navigation stays inside the app: the dev server origin or the packaged renderer file. */
export function isAppUrl(url: string, options: { devServerUrl?: string | undefined; rendererDir: string }): boolean {
  try {
    const parsed = new URL(url);
    if (options.devServerUrl) {
      return parsed.origin === new URL(options.devServerUrl).origin;
    }
    if (parsed.protocol !== "file:") {
      return false;
    }
    const filePath = decodeURIComponent(parsed.pathname).replace(/^\/([A-Za-z]:)/, "$1");
    const relative = path.relative(path.resolve(options.rendererDir), path.resolve(filePath));
    return relative !== "" ? !relative.startsWith("..") && !path.isAbsolute(relative) : true;
  } catch {
    return false;
  }
}

/** Decision for `setWindowOpenHandler`: always deny, optionally hand http(s) links to the OS browser. */
export function decideWindowOpen(url: string): { action: "deny"; openExternally: boolean } {
  return { action: "deny", openExternally: isSafeExternalUrl(url) };
}
