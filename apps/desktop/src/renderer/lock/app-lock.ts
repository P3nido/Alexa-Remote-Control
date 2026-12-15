import type { DaemonSettings } from "@remoterelay/shared";
import { hashAppLockPassword, validateAppLockPassword } from "@remoterelay/core/policy";

export type AppLockError = "TOO_SHORT" | "MISMATCH";

/** Builds the daemonSettings that enable the app lock, or the validation error. */
export async function buildEnabledLockSettings(
  current: DaemonSettings,
  password: string,
  confirmation: string,
): Promise<{ ok: true; settings: DaemonSettings } | { ok: false; error: AppLockError }> {
  const error = validateAppLockPassword(password, confirmation);
  if (error) {
    return { ok: false, error };
  }
  const { salt, hash } = await hashAppLockPassword(password);
  return { ok: true, settings: { ...current, appLockEnabled: true, appLockSalt: salt, appLockHash: hash } };
}

/** daemonSettings with the lock removed. */
export function buildDisabledLockSettings(current: DaemonSettings): DaemonSettings {
  return { ...current, appLockEnabled: false, appLockSalt: "", appLockHash: "" };
}
