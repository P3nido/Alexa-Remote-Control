import os from "node:os";
import path from "node:path";
import { ENV_VARS, type EnvBag } from "@remoterelay/shared";

export interface ResolveDataDirOptions {
  env?: EnvBag;
  platform: string;
  role: "service" | "user";
  homeDir?: string;
}

/** Resolves the per-role data directory (see SPEC 5.8). Pure: only reads what it is given. */
export function resolveDataDir(options: ResolveDataDirOptions): string {
  const env = options.env ?? {};
  const override = env[ENV_VARS.DATA_DIR]?.trim();
  if (override) {
    return override;
  }
  const home = options.homeDir ?? os.homedir();
  if (options.platform === "win32") {
    if (options.role === "service") {
      const programData = env["ProgramData"]?.trim() || "C:\\ProgramData";
      return path.win32.join(programData, "RemoteRelay", "service");
    }
    const appData = env["APPDATA"]?.trim() || path.win32.join(home, "AppData", "Roaming");
    return path.win32.join(appData, "RemoteRelay");
  }
  if (options.platform === "darwin") {
    return options.role === "service"
      ? "/Library/Application Support/RemoteRelay"
      : path.posix.join(home, "Library", "Application Support", "RemoteRelay");
  }
  return options.role === "service" ? "/var/lib/remoterelay" : path.posix.join(home, ".config", "remoterelay");
}
