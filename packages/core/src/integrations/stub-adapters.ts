import type { DesktopConfig, IntegrationAdapter, IntegrationStatus } from "@remoterelay/shared";

export interface StubIntegrationAdapterOptions {
  getConfig?: () => DesktopConfig | null;
}

/**
 * HomeKit / Matter are out of scope for this rebuild: the adapter only reports a "stub" status
 * (with the HomeKit setup code from the config when available) so the UI has something to show.
 */
export function createStubIntegrationAdapter(
  name: "homekit" | "matter",
  options: StubIntegrationAdapterOptions = {},
): IntegrationAdapter {
  let started = false;
  const label = name === "homekit" ? "HomeKit" : "Matter";

  const buildStatus = (): IntegrationStatus => {
    const config = options.getConfig?.() ?? null;
    const setupCode = name === "homekit" && config ? config.homeKitIdentity.pincode : null;
    return {
      integration: name,
      state: "stub",
      message: `${label} is out of scope in this rebuild; this is a stub adapter and no accessory is published.`,
      pairing: { setupCode, setupUri: null, paired: false },
      details: { started },
    };
  };

  return {
    name,
    async start(): Promise<void> {
      started = true;
    },
    async stop(): Promise<void> {
      started = false;
    },
    async status(): Promise<IntegrationStatus> {
      return buildStatus();
    },
    async resetPairing(): Promise<IntegrationStatus> {
      return buildStatus();
    },
  };
}
