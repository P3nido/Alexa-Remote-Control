import type {
  AlexaRuntimeStatus,
  DesktopConfig,
  HomeAssistantBridgeStatus,
  ServiceStateSnapshot,
  SubscriptionFields,
} from "@remoterelay/shared";

export function disabledHaStatus(host: string, lastError: string | null = null): HomeAssistantBridgeStatus {
  return {
    enabled: false,
    listening: false,
    host,
    port: null,
    pairingCode: null,
    pairingCodeExpiresAt: null,
    pairedClients: 0,
    lastCommandAt: null,
    lastError,
  };
}

export function buildServiceState(input: {
  serviceVersion: string;
  startedAt: string;
  platform: string;
  ipcEndpoint: string | null;
  userAppConnected: boolean;
  signedIn: boolean;
  powerDryRun: boolean;
  alexa: AlexaRuntimeStatus;
  haBridge: HomeAssistantBridgeStatus;
}): ServiceStateSnapshot {
  return { ...input };
}

/** The subscription part of the config: owned by the service (filled from its own cloud license fetch). */
export function subscriptionFieldsOf(config: DesktopConfig): SubscriptionFields {
  return {
    subscriptionActive: config.subscriptionActive,
    subscriptionPlan: config.subscriptionPlan,
    subscriptionEffectivePlan: config.subscriptionEffectivePlan,
    subscriptionStatus: config.subscriptionStatus,
    subscriptionExpiresAt: config.subscriptionExpiresAt,
    subscriptionTrial: config.subscriptionTrial,
    maxCustomSources: config.maxCustomSources,
  };
}
