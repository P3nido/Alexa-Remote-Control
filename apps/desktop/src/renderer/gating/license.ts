import type { DesktopConfig, LicenseBlockReason, LicenseState, PlanFeature } from "@remoterelay/shared";
import { isFeatureAllowed, resolveLicenseState } from "@remoterelay/core/policy";

/** Derives the UX license view from the persisted config (client-side check only; the cloud enforces). */
export function licenseFromConfig(config: DesktopConfig, nowMs: number = Date.now()): LicenseState {
  const device = config.cloudDevices.find((candidate) => candidate.id === config.cloudDeviceId);
  return resolveLicenseState(
    {
      subscriptionActive: config.subscriptionActive,
      subscriptionPlan: config.subscriptionPlan,
      subscriptionEffectivePlan: config.subscriptionEffectivePlan,
      subscriptionStatus: config.subscriptionStatus,
      subscriptionExpiresAt: config.subscriptionExpiresAt,
      subscriptionTrial: config.subscriptionTrial,
      maxCustomSources: config.maxCustomSources,
      isAuthenticated: config.auth.isAuthenticated,
      deviceDisabledReason: device && !device.isActive ? (device.disabledReason ?? "DEVICE_DISABLED_BY_PLAN") : null,
    },
    nowMs,
  );
}

/** Why a feature is unavailable right now, or null when it can be used. */
export function featureBlockReason(license: LicenseState, feature: PlanFeature): LicenseBlockReason | null {
  if (isFeatureAllowed(license, feature)) {
    return null;
  }
  return license.blockedReason ?? "PLAN_REQUIRED";
}

/** Whole-dashboard block: any license block reason, otherwise the feature check. */
export function dashboardBlockReason(license: LicenseState, feature: PlanFeature): LicenseBlockReason | null {
  return license.blockedReason ?? featureBlockReason(license, feature);
}
