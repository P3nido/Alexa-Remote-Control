import {
  PLAN_FEATURE_MATRIX,
  SOURCE_LIMITS,
  type CloudDevice,
  type CloudLicense,
  type LicenseBlockReason,
  type LicenseState,
  type PlanFeature,
  type SubscriptionFields,
  type SubscriptionPlan,
  type SubscriptionStatus,
  type SubscriptionTrial,
} from "@remoterelay/shared";

function isPaidPlan(plan: SubscriptionPlan): plan is "pro" | "ultimate" {
  return plan === "pro" || plan === "ultimate";
}

function isLiveStatus(status: SubscriptionStatus): boolean {
  return status === "active" || status === "trialing";
}

/** null/empty = never expires; unparsable dates count as expired (fail closed). */
function isStillValid(expiresAt: string | null | undefined, nowMs: number): boolean {
  if (expiresAt === null || expiresAt === undefined || expiresAt === "") {
    return true;
  }
  const ms = Date.parse(expiresAt);
  return Number.isFinite(ms) && ms > nowMs;
}

function isTrialRunning(trial: SubscriptionTrial | null, nowMs: number): boolean {
  if (!trial || !trial.active || !trial.endsAt) {
    return false;
  }
  const ends = Date.parse(trial.endsAt);
  return Number.isFinite(ends) && ends > nowMs;
}

function effectivePlanOf(basePlan: SubscriptionPlan, trialActive: boolean): SubscriptionPlan {
  return trialActive && basePlan !== "ultimate" ? "pro" : basePlan;
}

export function resolveLicenseState(
  input: SubscriptionFields & { isAuthenticated: boolean; deviceDisabledReason?: string | null },
  nowMs: number = Date.now(),
): LicenseState {
  const basePlan = input.subscriptionPlan;
  const trial = input.subscriptionTrial;
  const trialActive = isTrialRunning(trial, nowMs);
  const plan = effectivePlanOf(basePlan, trialActive);
  const status = input.subscriptionStatus;
  const expiresAt = input.subscriptionExpiresAt;

  const subscriptionPaid = isPaidPlan(basePlan) && isLiveStatus(status) && isStillValid(expiresAt, nowMs);
  const paidActive = subscriptionPaid || trialActive;

  let blockedReason: LicenseBlockReason | null = null;
  if (!input.isAuthenticated) {
    blockedReason = "NOT_AUTHENTICATED";
  } else if (input.deviceDisabledReason) {
    blockedReason = "DEVICE_DISABLED_BY_PLAN";
  } else if (!paidActive) {
    if (isPaidPlan(basePlan) && (status === "expired" || !isStillValid(expiresAt, nowMs))) {
      blockedReason = "SUBSCRIPTION_EXPIRED";
    } else if (isPaidPlan(basePlan) && !isLiveStatus(status)) {
      blockedReason = "SUBSCRIPTION_INACTIVE";
    } else {
      blockedReason = "PLAN_REQUIRED";
    }
  }

  let features: PlanFeature[] = [];
  if (blockedReason === null && isPaidPlan(plan)) {
    features = [...PLAN_FEATURE_MATRIX[plan]];
  }

  return {
    plan,
    basePlan,
    status,
    paidActive,
    expiresAt,
    trial,
    trialActive,
    maxCustomSources: paidActive && plan === "ultimate" ? SOURCE_LIMITS.ultimateMaxCustomSources : SOURCE_LIMITS.defaultMaxCustomSources,
    features,
    blockedReason,
  };
}

export function isFeatureAllowed(license: LicenseState, feature: PlanFeature): boolean {
  return license.blockedReason === null && license.features.includes(feature);
}

export function subscriptionFieldsFromCloud(license: CloudLicense, nowMs: number = Date.now()): SubscriptionFields {
  const basePlan: SubscriptionPlan = license.basePlan !== "unknown" ? license.basePlan : license.plan;
  const trialActive = isTrialRunning(license.trial, nowMs);
  const effective = effectivePlanOf(basePlan, trialActive);
  const subscriptionActive =
    (isPaidPlan(basePlan) && isLiveStatus(license.status) && isStillValid(license.expiresAt, nowMs)) || trialActive;
  const partial = {
    subscriptionActive,
    subscriptionPlan: basePlan,
    subscriptionEffectivePlan: effective,
    subscriptionExpiresAt: license.expiresAt,
  };
  return {
    ...partial,
    subscriptionStatus: license.status,
    subscriptionTrial: license.trial,
    maxCustomSources: resolveMaxCustomSources(partial, nowMs),
  };
}

/** 40 only for a paid-active ultimate plan, otherwise 20. */
export function resolveMaxCustomSources(
  fields: Pick<
    SubscriptionFields,
    "subscriptionActive" | "subscriptionPlan" | "subscriptionEffectivePlan" | "subscriptionExpiresAt"
  >,
  nowMs: number = Date.now(),
): number {
  const ultimate = fields.subscriptionPlan === "ultimate" || fields.subscriptionEffectivePlan === "ultimate";
  if (ultimate && fields.subscriptionActive && isStillValid(fields.subscriptionExpiresAt, nowMs)) {
    return SOURCE_LIMITS.ultimateMaxCustomSources;
  }
  return SOURCE_LIMITS.defaultMaxCustomSources;
}

function rankOf(device: CloudDevice): number {
  return device.activationRank ?? Number.POSITIVE_INFINITY;
}

/** Applies the plan's device window: lowest activationRank first, the rest are disabled. */
export function resolveDeviceActivation(devices: readonly CloudDevice[]): CloudDevice[] {
  const sorted = [...devices].sort((a, b) => {
    const rankDiff = rankOf(a) - rankOf(b);
    if (rankDiff !== 0 && !Number.isNaN(rankDiff)) {
      return rankDiff;
    }
    return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
  });
  const limit = sorted[0]?.maxActiveDevices ?? 1;
  return sorted.map((device, index) =>
    index < limit
      ? { ...device, isActive: true, disabledReason: null }
      : { ...device, isActive: false, disabledReason: "DEVICE_DISABLED_BY_PLAN" },
  );
}

