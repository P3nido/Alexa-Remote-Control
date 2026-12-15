import { CONFIG_LIMITS, normalizeMacAddress, type CloudDevice, type CloudPlatform } from "@remoterelay/shared";

export type MacEditResult =
  | { ok: true; macs: string[] }
  | { ok: false; error: "INVALID" | "LIMIT" };

/** Adds a MAC (normalized to AA:BB:CC:DD:EE:FF). Duplicates are a silent no-op. */
export function addMacAddress(current: readonly string[], raw: string): MacEditResult {
  const mac = normalizeMacAddress(raw.trim());
  if (mac === null) {
    return { ok: false, error: "INVALID" };
  }
  if (current.includes(mac)) {
    return { ok: true, macs: [...current] };
  }
  if (current.length >= CONFIG_LIMITS.maxMacAddresses) {
    return { ok: false, error: "LIMIT" };
  }
  return { ok: true, macs: [...current, mac] };
}

export function removeMacAddress(current: readonly string[], mac: string): string[] {
  return current.filter((entry) => entry !== mac);
}

export function isValidMacInput(raw: string): boolean {
  return normalizeMacAddress(raw.trim()) !== null;
}

export interface ActiveWindow {
  active: number;
  max: number;
}

/** {active}/{max} for the plan's active-device window. */
export function computeActiveWindow(devices: readonly CloudDevice[]): ActiveWindow {
  const active = devices.filter((device) => device.isActive).length;
  const max = devices.reduce((highest, device) => Math.max(highest, device.maxActiveDevices), 0);
  return { active, max: Math.max(max, active) };
}

export function isDisabledByPlan(device: CloudDevice): boolean {
  return !device.isActive && device.disabledReason !== null;
}

/** Current computer first, then by activation rank (null last), then name. */
export function sortDevices(devices: readonly CloudDevice[], currentId: string): CloudDevice[] {
  return [...devices].sort((a, b) => {
    if (a.id === currentId) {
      return -1;
    }
    if (b.id === currentId) {
      return 1;
    }
    const rankA = a.activationRank ?? Number.MAX_SAFE_INTEGER;
    const rankB = b.activationRank ?? Number.MAX_SAFE_INTEGER;
    return rankA - rankB || a.displayName.localeCompare(b.displayName);
  });
}

export const PLATFORM_LABELS: Readonly<Record<CloudPlatform, string>> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
};

/** Trimmed display name or null when empty / unchanged-length-invalid. */
export function validateDisplayName(raw: string): string | null {
  const name = raw.trim();
  return name.length > 0 && name.length <= CONFIG_LIMITS.maxDisplayNameLength ? name : null;
}
