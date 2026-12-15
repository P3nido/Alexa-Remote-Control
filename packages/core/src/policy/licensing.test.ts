import { describe, expect, it } from "vitest";
import {
  PLAN_FEATURE_MATRIX,
  PLAN_FEATURES,
  type CloudDevice,
  type CloudLicense,
  type SubscriptionFields,
  type SubscriptionPlan,
  type SubscriptionStatus,
  type SubscriptionTrial,
} from "@remoterelay/shared";
import {
  isFeatureAllowed,
  resolveDeviceActivation,
  resolveLicenseState,
  resolveMaxCustomSources,
  subscriptionFieldsFromCloud,
} from "./index.js";

const NOW = Date.parse("2026-06-01T12:00:00.000Z");
const PAST = "2026-05-01T00:00:00.000Z";
const FUTURE = "2026-07-01T00:00:00.000Z";

function trial(active: boolean, endsAt: string | null): SubscriptionTrial {
  return { kind: "pro_trial", active, startedAt: PAST, endsAt, remainingSeconds: null, basePlan: "free" };
}

function fields(
  plan: SubscriptionPlan,
  status: SubscriptionStatus,
  expiresAt: string | null,
  subscriptionTrial: SubscriptionTrial | null = null,
): SubscriptionFields {
  return {
    subscriptionActive: false,
    subscriptionPlan: plan,
    subscriptionEffectivePlan: plan,
    subscriptionStatus: status,
    subscriptionExpiresAt: expiresAt,
    subscriptionTrial,
    maxCustomSources: 20,
  };
}

describe("resolveLicenseState matrix", () => {
  const plans: SubscriptionPlan[] = ["free", "pro", "ultimate"];
  const statuses: SubscriptionStatus[] = ["active", "trialing", "expired", "canceled"];
  const expiries: Array<string | null> = [PAST, FUTURE, null];

  it("paidActive iff paid plan, live status and unexpired", () => {
    for (const plan of plans) {
      for (const status of statuses) {
        for (const expiresAt of expiries) {
          const license = resolveLicenseState({ ...fields(plan, status, expiresAt), isAuthenticated: true }, NOW);
          const expected =
            plan !== "free" && (status === "active" || status === "trialing") && (expiresAt === null || expiresAt === FUTURE);
          expect(license.paidActive, `${plan}/${status}/${expiresAt}`).toBe(expected);
          expect(license.blockedReason === null, `${plan}/${status}/${expiresAt}`).toBe(expected);
          expect(license.features).toEqual(expected ? [...PLAN_FEATURE_MATRIX[plan as "pro" | "ultimate"]] : []);
        }
      }
    }
  });

  it("applies a running trial as effective pro", () => {
    const license = resolveLicenseState(
      { ...fields("free", "unknown", null, trial(true, FUTURE)), isAuthenticated: true },
      NOW,
    );
    expect(license.trialActive).toBe(true);
    expect(license.plan).toBe("pro");
    expect(license.basePlan).toBe("free");
    expect(license.paidActive).toBe(true);
    expect(license.blockedReason).toBeNull();
    for (const feature of PLAN_FEATURES) {
      expect(isFeatureAllowed(license, feature)).toBe(true);
    }
    expect(license.maxCustomSources).toBe(20);
  });

  it("ignores an expired or inactive trial", () => {
    for (const t of [trial(true, PAST), trial(false, FUTURE), trial(true, null)]) {
      const license = resolveLicenseState({ ...fields("free", "active", null, t), isAuthenticated: true }, NOW);
      expect(license.trialActive).toBe(false);
      expect(license.plan).toBe("free");
      expect(license.blockedReason).toBe("PLAN_REQUIRED");
    }
  });

  it("orders block reasons by precedence", () => {
    const expired = fields("pro", "expired", PAST);
    expect(resolveLicenseState({ ...expired, isAuthenticated: false, deviceDisabledReason: "x" }, NOW).blockedReason).toBe(
      "NOT_AUTHENTICATED",
    );
    expect(
      resolveLicenseState({ ...expired, isAuthenticated: true, deviceDisabledReason: "DEVICE_DISABLED_BY_PLAN" }, NOW)
        .blockedReason,
    ).toBe("DEVICE_DISABLED_BY_PLAN");
    expect(resolveLicenseState({ ...expired, isAuthenticated: true }, NOW).blockedReason).toBe("SUBSCRIPTION_EXPIRED");
    expect(
      resolveLicenseState({ ...fields("pro", "active", PAST), isAuthenticated: true }, NOW).blockedReason,
    ).toBe("SUBSCRIPTION_EXPIRED");
    expect(
      resolveLicenseState({ ...fields("ultimate", "canceled", FUTURE), isAuthenticated: true }, NOW).blockedReason,
    ).toBe("SUBSCRIPTION_INACTIVE");
    expect(resolveLicenseState({ ...fields("free", "active", null), isAuthenticated: true }, NOW).blockedReason).toBe(
      "PLAN_REQUIRED",
    );
    expect(resolveLicenseState({ ...fields("unknown", "unknown", null), isAuthenticated: true }, NOW).blockedReason).toBe(
      "PLAN_REQUIRED",
    );
  });

  it("gives 40 custom sources only to paid-active ultimate", () => {
    const ultimate = resolveLicenseState({ ...fields("ultimate", "active", FUTURE), isAuthenticated: true }, NOW);
    expect(ultimate.maxCustomSources).toBe(40);
    const lapsed = resolveLicenseState({ ...fields("ultimate", "expired", PAST), isAuthenticated: true }, NOW);
    expect(lapsed.maxCustomSources).toBe(20);
    const pro = resolveLicenseState({ ...fields("pro", "active", null), isAuthenticated: true }, NOW);
    expect(pro.maxCustomSources).toBe(20);
  });

  it("isFeatureAllowed respects blocked state", () => {
    const blocked = resolveLicenseState({ ...fields("pro", "active", null), isAuthenticated: false }, NOW);
    expect(isFeatureAllowed(blocked, "remote_shutdown")).toBe(false);
    const ok = resolveLicenseState({ ...fields("pro", "active", null), isAuthenticated: true }, NOW);
    expect(isFeatureAllowed(ok, "remote_shutdown")).toBe(true);
  });
});

describe("resolveMaxCustomSources", () => {
  const base = {
    subscriptionActive: true,
    subscriptionPlan: "ultimate",
    subscriptionEffectivePlan: "ultimate",
    subscriptionExpiresAt: null,
  } as const;

  it("is 40 only for active, unexpired ultimate", () => {
    expect(resolveMaxCustomSources(base, NOW)).toBe(40);
    expect(resolveMaxCustomSources({ ...base, subscriptionExpiresAt: FUTURE }, NOW)).toBe(40);
    expect(resolveMaxCustomSources({ ...base, subscriptionExpiresAt: PAST }, NOW)).toBe(20);
    expect(resolveMaxCustomSources({ ...base, subscriptionActive: false }, NOW)).toBe(20);
    expect(
      resolveMaxCustomSources({ ...base, subscriptionPlan: "pro", subscriptionEffectivePlan: "pro" }, NOW),
    ).toBe(20);
  });
});

describe("subscriptionFieldsFromCloud", () => {
  function cloud(overrides: Partial<CloudLicense>): CloudLicense {
    return {
      plan: "free",
      basePlan: "free",
      status: "active",
      expiresAt: null,
      trial: null,
      trialUsed: false,
      maxActiveDevices: 1,
      maxCustomSources: 20,
      ...overrides,
    };
  }

  it("maps an active ultimate subscription", () => {
    const result = subscriptionFieldsFromCloud(
      cloud({ plan: "ultimate", basePlan: "ultimate", expiresAt: FUTURE, maxCustomSources: 40 }),
      NOW,
    );
    expect(result).toMatchObject({
      subscriptionActive: true,
      subscriptionPlan: "ultimate",
      subscriptionEffectivePlan: "ultimate",
      subscriptionStatus: "active",
      maxCustomSources: 40,
    });
  });

  it("maps a running free trial to effective pro", () => {
    const result = subscriptionFieldsFromCloud(cloud({ plan: "pro", trial: trial(true, FUTURE) }), NOW);
    expect(result.subscriptionPlan).toBe("free");
    expect(result.subscriptionEffectivePlan).toBe("pro");
    expect(result.subscriptionActive).toBe(true);
  });

  it("downgrades an expired trial and a lapsed subscription", () => {
    const expiredTrial = subscriptionFieldsFromCloud(cloud({ plan: "pro", trial: trial(true, PAST) }), NOW);
    expect(expiredTrial.subscriptionEffectivePlan).toBe("free");
    expect(expiredTrial.subscriptionActive).toBe(false);
    const lapsed = subscriptionFieldsFromCloud(
      cloud({ plan: "pro", basePlan: "pro", status: "canceled", expiresAt: PAST }),
      NOW,
    );
    expect(lapsed.subscriptionActive).toBe(false);
    expect(lapsed.maxCustomSources).toBe(20);
  });
});

describe("resolveDeviceActivation", () => {
  function device(id: string, rank: number | null, createdAt: string, max: number): CloudDevice {
    return {
      id,
      displayName: id,
      platform: "windows",
      localIp: null,
      macAddresses: [],
      createdAt,
      updatedAt: createdAt,
      isActive: true,
      activationRank: rank,
      maxActiveDevices: max,
      disabledReason: null,
    };
  }

  it("activates the first N by rank, null ranks last then createdAt", () => {
    const result = resolveDeviceActivation([
      device("c", null, "2026-01-03T00:00:00Z", 2),
      device("b", 2, "2026-01-02T00:00:00Z", 2),
      device("a", 1, "2026-01-05T00:00:00Z", 2),
      device("d", null, "2026-01-01T00:00:00Z", 2),
    ]);
    expect(result.map((entry) => entry.id)).toEqual(["a", "b", "d", "c"]);
    expect(result.map((entry) => entry.isActive)).toEqual([true, true, false, false]);
    expect(result[2]?.disabledReason).toBe("DEVICE_DISABLED_BY_PLAN");
    expect(result[0]?.disabledReason).toBeNull();
  });

  it("handles empty input and does not mutate", () => {
    expect(resolveDeviceActivation([])).toEqual([]);
    const input = [device("x", 1, "2026-01-01T00:00:00Z", 1), device("y", 2, "2026-01-02T00:00:00Z", 1)];
    const snapshot = JSON.stringify(input);
    resolveDeviceActivation(input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});
