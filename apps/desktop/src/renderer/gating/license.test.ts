import { describe, expect, it } from "vitest";
import { createDefaultDesktopConfig } from "@remoterelay/core/policy";
import { dashboardBlockReason, featureBlockReason, licenseFromConfig } from "./license.js";

const NOW = Date.parse("2026-06-01T00:00:00Z");

describe("license gating", () => {
  it("blocks everything when signed out", () => {
    const license = licenseFromConfig(createDefaultDesktopConfig(), NOW);
    expect(license.paidActive).toBe(false);
    expect(dashboardBlockReason(license, "remote_shutdown")).not.toBeNull();
  });

  it("allows paid features for an active pro user", () => {
    const base = createDefaultDesktopConfig();
    const config = {
      ...base,
      auth: { ...base.auth, isAuthenticated: true },
      subscriptionActive: true,
      subscriptionPlan: "pro" as const,
      subscriptionEffectivePlan: "pro" as const,
      subscriptionStatus: "active" as const,
    };
    const license = licenseFromConfig(config, NOW);
    expect(license.paidActive).toBe(true);
    expect(featureBlockReason(license, "remote_shutdown")).toBeNull();
    expect(dashboardBlockReason(license, "alexa_remote_control")).toBeNull();
  });

  it("reports PLAN_REQUIRED for an authenticated free user", () => {
    const base = createDefaultDesktopConfig();
    const config = { ...base, auth: { ...base.auth, isAuthenticated: true } };
    const license = licenseFromConfig(config, NOW);
    expect(featureBlockReason(license, "remote_shutdown")).not.toBeNull();
  });
});
