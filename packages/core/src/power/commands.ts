import { ENV_VARS } from "@remoterelay/shared";
import type { EnvBag, PowerAction, PowerCommandSpec } from "@remoterelay/shared";

const WIN_SUSPEND_SCRIPT =
  "Add-Type -AssemblyName System.Windows.Forms; " +
  "[System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false) | Out-Null";

/** Builds the concrete OS invocation for a power action. Pure: nothing is executed here. */
export function createPowerCommand(
  action: PowerAction,
  platform: string,
  options: { force?: boolean } = {},
): PowerCommandSpec {
  const force = options.force === true;
  switch (platform) {
    case "win32": {
      if (action === "shutdown") {
        return {
          file: "shutdown.exe",
          args: force ? ["/s", "/t", "0", "/f"] : ["/s", "/t", "0"],
          description: `Windows shutdown${force ? " (forced)" : ""}`,
        };
      }
      if (action === "hibernate") {
        return { file: "shutdown.exe", args: ["/h"], description: "Windows hibernate" };
      }
      return {
        file: "powershell.exe",
        args: ["-NoProfile", "-NonInteractive", "-Command", WIN_SUSPEND_SCRIPT],
        description: "Windows suspend",
      };
    }
    case "linux": {
      const verb = action === "shutdown" ? "poweroff" : action;
      return { file: "systemctl", args: [verb], description: `Linux ${verb}` };
    }
    case "darwin": {
      if (action === "shutdown") {
        return { file: "shutdown", args: ["-h", "now"], description: "macOS shutdown" };
      }
      return { file: "pmset", args: ["sleepnow"], description: `macOS ${action} (sleep)` };
    }
    default:
      throw new Error("UNSUPPORTED_PLATFORM");
  }
}

/** Dry-run unless REMOTERELAY_POWER_DRY_RUN is exactly "0" or "false". */
export function resolvePowerDryRun(env: EnvBag = process.env): boolean {
  const raw = env[ENV_VARS.POWER_DRY_RUN];
  if (raw === undefined) {
    return true;
  }
  const value = raw.trim().toLowerCase();
  return !(value === "0" || value === "false");
}
