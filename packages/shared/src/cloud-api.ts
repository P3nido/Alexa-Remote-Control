import { z } from "zod";
import {
  CloudDeviceSchema,
  CloudPlatformSchema,
  SubscriptionPlanSchema,
  SubscriptionStatusSchema,
  SubscriptionTrialSchema,
} from "./desktop-config.js";
import { AlexaCommandAckSchema, AlexaCommandWireSchema, MqttTopicsSchema } from "./alexa-mqtt.js";

/**
 * REST contract of the cloud API (`/v1`). Implemented by apps/mock-cloud, consumed by
 * core/provisioning CloudApiClient. JSON bodies, `Authorization: Bearer <accessToken>`
 * on every /v1/me, /v1/devices and /v1/alexa route. Errors: non-2xx + CloudErrorBody.
 */

export const CLOUD_ROUTES = {
  authLogin: "/v1/auth/login",
  authRefresh: "/v1/auth/refresh",
  authDeviceStart: "/v1/auth/device/start",
  authDeviceToken: "/v1/auth/device/token",
  /** mock-only: approves a pending device code (stands in for the hosted UI) */
  authDeviceApprove: "/v1/auth/device/approve",
  meProfile: "/v1/me/profile",
  meProfileLocation: "/v1/me/profile/location",
  meProfileLegalAcceptance: "/v1/me/profile/legal-acceptance",
  meLicense: "/v1/me/license",
  meTrialStart: "/v1/me/license/trial",
  meBilling: "/v1/me/billing",
  meInteractionCloudState: "/v1/me/interaction-cloud-state",
  meInteractionEvents: "/v1/me/interaction-events",
  devices: "/v1/devices",
  /** GET/PUT/DELETE; :deviceId */
  device: "/v1/devices/:deviceId",
  alexaAccountLinking: "/v1/alexa/account-linking",
  deviceAlexaIntegration: "/v1/devices/:deviceId/alexa/integration",
  deviceAlexaProvisionIntents: "/v1/devices/:deviceId/alexa/provision-intents",
  deviceAlexaProvisionFinalize: "/v1/devices/:deviceId/alexa/provision-intents/:intentId/finalize",
  /** mock-only dev helpers */
  devPublishCommand: "/v1/dev/devices/:deviceId/commands",
  devListAcks: "/v1/dev/devices/:deviceId/acks",
  devSetPlan: "/v1/dev/users/:email/plan",
  health: "/healthz",
} as const;

/** Replaces `:param` placeholders with URI-encoded values. */
export function buildCloudPath(template: string, params: Readonly<Record<string, string>> = {}): string {
  return template.replace(/:([A-Za-z]+)/g, (_match, name: string) => {
    const value = params[name];
    if (value === undefined) {
      throw new Error(`Missing path parameter: ${name}`);
    }
    return encodeURIComponent(value);
  });
}

export const CloudErrorBodySchema = z.object({
  error: z.string().optional(),
  message: z.string().optional(),
});
export type CloudErrorBody = z.infer<typeof CloudErrorBodySchema>;

/* ---------------------------- auth -------------------------------- */

export const PasswordLoginRequestSchema = z.object({
  email: z.string().email().max(160),
  password: z.string().min(1).max(256),
});
export type PasswordLoginRequest = z.infer<typeof PasswordLoginRequestSchema>;

export const RefreshRequestSchema = z.object({ refreshToken: z.string().min(1) });
export type RefreshRequest = z.infer<typeof RefreshRequestSchema>;

export const TokenResponseSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string(),
  idToken: z.string(),
  tokenType: z.literal("Bearer"),
  /** seconds */
  expiresIn: z.number().int().positive(),
  scope: z.string(),
  userEmail: z.string(),
});
export type TokenResponse = z.infer<typeof TokenResponseSchema>;

export const DeviceStartRequestSchema = z.object({ clientName: z.string().max(120) });
export type DeviceStartRequest = z.infer<typeof DeviceStartRequestSchema>;

export const DeviceStartResponseSchema = z.object({
  deviceCode: z.string().min(1),
  userCode: z.string().min(1),
  verificationUri: z.string(),
  verificationUriComplete: z.string(),
  expiresIn: z.number().int().positive(),
  interval: z.number().int().positive(),
});
export type DeviceStartResponse = z.infer<typeof DeviceStartResponseSchema>;

export const DeviceTokenRequestSchema = z.object({ deviceCode: z.string().min(1) });
export type DeviceTokenRequest = z.infer<typeof DeviceTokenRequestSchema>;

/** Returned with HTTP 400 from /v1/auth/device/token while not yet complete. */
export const DEVICE_TOKEN_PENDING_ERRORS = ["authorization_pending", "slow_down", "expired_token", "access_denied"] as const;
export type DeviceTokenPendingError = (typeof DEVICE_TOKEN_PENDING_ERRORS)[number];

export const DeviceApproveRequestSchema = z.object({ userCode: z.string().min(1) });

/* --------------------------- profile ------------------------------- */

export const ProfileSchema = z.object({
  userId: z.string(),
  email: z.string(),
  displayName: z.string(),
  locale: z.string(),
  country: z.string().nullable(),
  legalAcceptedAt: z.string().nullable(),
  legalAcceptedVersion: z.string().nullable(),
  createdAt: z.string(),
});
export type Profile = z.infer<typeof ProfileSchema>;

export const ProfileLocationRequestSchema = z.object({
  country: z.string().min(2).max(2),
  region: z.string().max(80).optional(),
});
export const LegalAcceptanceRequestSchema = z.object({ version: z.string().min(1).max(40) });
export type LegalAcceptanceRequest = z.infer<typeof LegalAcceptanceRequestSchema>;

/* --------------------------- license ------------------------------- */

export const CloudLicenseSchema = z.object({
  plan: SubscriptionPlanSchema,
  basePlan: SubscriptionPlanSchema,
  status: SubscriptionStatusSchema,
  expiresAt: z.string().nullable(),
  trial: SubscriptionTrialSchema.nullable(),
  /** true once the one-off Pro trial was consumed */
  trialUsed: z.boolean(),
  maxActiveDevices: z.number().int().positive(),
  maxCustomSources: z.number().int().positive(),
});
export type CloudLicense = z.infer<typeof CloudLicenseSchema>;

export const CloudBillingSchema = z.object({
  plan: SubscriptionPlanSchema,
  status: SubscriptionStatusSchema,
  currentPeriodEnd: z.string().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  managementUrl: z.string(),
  pricingUrl: z.string(),
});
export type CloudBilling = z.infer<typeof CloudBillingSchema>;

export const DevSetPlanRequestSchema = z.object({
  plan: SubscriptionPlanSchema,
  status: SubscriptionStatusSchema,
  expiresAt: z.string().nullable(),
});
export type DevSetPlanRequest = z.infer<typeof DevSetPlanRequestSchema>;

/* -------------------------- interaction ---------------------------- */

export const InteractionCloudStateSchema = z.object({
  lastInteractionAt: z.string().nullable(),
  counters: z.record(z.number().int().nonnegative()),
});
export type InteractionCloudState = z.infer<typeof InteractionCloudStateSchema>;

export const InteractionEventsRequestSchema = z.object({
  events: z
    .array(z.object({ type: z.string().min(1).max(80), at: z.string(), deviceId: z.string().nullable() }))
    .max(100),
});
export type InteractionEventsRequest = z.infer<typeof InteractionEventsRequestSchema>;

/* --------------------------- devices ------------------------------- */

export const DeviceListResponseSchema = z.object({ devices: z.array(CloudDeviceSchema) });
export type DeviceListResponse = z.infer<typeof DeviceListResponseSchema>;

/** POST /v1/devices (create, server assigns id when omitted) and PUT /v1/devices/:id (upsert). */
export const DeviceUpsertRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  displayName: z.string().min(1).max(80),
  platform: CloudPlatformSchema,
  localIp: z.string().max(128).nullable().optional(),
  macAddresses: z.array(z.string()).max(32).default([]),
  isActive: z.boolean().optional(),
});
export type DeviceUpsertRequest = z.input<typeof DeviceUpsertRequestSchema>;
/** Response: CloudDeviceSchema */

/* ---------------------------- alexa -------------------------------- */

export const AccountLinkingSchema = z.object({
  linked: z.boolean(),
  linkedAt: z.string().nullable(),
  skillEnabled: z.boolean(),
  region: z.string().nullable(),
});
export type AccountLinking = z.infer<typeof AccountLinkingSchema>;

export const IotCoreInfoSchema = z.object({
  thingName: z.string(),
  certificateId: z.string(),
  policyName: z.string(),
  attachedAt: z.string().nullable(),
});
export type IotCoreInfo = z.infer<typeof IotCoreInfoSchema>;

export const DeviceAlexaIntegrationSchema = z.object({
  deviceId: z.string(),
  provisioned: z.boolean(),
  iotCore: IotCoreInfoSchema.nullable(),
  lastProvisionedAt: z.string().nullable(),
  mqtt: z.object({ endpoint: z.string(), topics: MqttTopicsSchema }).nullable(),
});
export type DeviceAlexaIntegration = z.infer<typeof DeviceAlexaIntegrationSchema>;

export const ProvisionIntentRequestSchema = z.object({
  normalizedMac: z.string().regex(/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/),
  hostFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  idempotencyKey: z.string().min(8).max(120),
  keyAlgorithm: z.literal("RSA_2048"),
});
export type ProvisionIntentRequest = z.infer<typeof ProvisionIntentRequestSchema>;

export const ProvisionIntentResponseSchema = z.object({
  intentId: z.string().min(1),
  nonce: z.string().min(1),
  expiresAt: z.string(),
});
export type ProvisionIntentResponse = z.infer<typeof ProvisionIntentResponseSchema>;

export const ProvisionFinalizeRequestSchema = z.object({
  nonce: z.string().min(1),
  csrPem: z.string().includes("CERTIFICATE REQUEST"),
  idempotencyKey: z.string().min(8).max(120),
  proofOfPossessionSignature: z.string().nullable(),
});
export type ProvisionFinalizeRequest = z.infer<typeof ProvisionFinalizeRequestSchema>;

export const ProvisionFinalizeResponseSchema = z.object({
  deviceId: z.string().min(1),
  certificate: z.object({
    certificatePem: z.string().min(1),
    certificateArn: z.string().nullable(),
    caPem: z.string().nullable(),
  }),
  mqtt: z.object({
    endpoint: z.string().min(1),
    clientId: z.string().min(1),
    username: z.string().nullable(),
    password: z.string().nullable(),
    topics: MqttTopicsSchema,
  }),
  iotCore: IotCoreInfoSchema,
  lastProvisionedAt: z.string(),
});
export type ProvisionFinalizeResponse = z.infer<typeof ProvisionFinalizeResponseSchema>;

/* ---------------------------- dev ---------------------------------- */

/** POST /v1/dev/devices/:deviceId/commands body; commandId auto-generated if missing. */
export const DevPublishCommandRequestSchema = AlexaCommandWireSchema.partial({ commandId: true });
export type DevPublishCommandRequest = z.infer<typeof DevPublishCommandRequestSchema>;
export const DevPublishCommandResponseSchema = z.object({ commandId: z.string(), topic: z.string() });
export type DevPublishCommandResponse = z.infer<typeof DevPublishCommandResponseSchema>;

/** GET /v1/dev/devices/:deviceId/acks?commandId=... */
export const DevAckListResponseSchema = z.object({ acks: z.array(AlexaCommandAckSchema) });
export type DevAckListResponse = z.infer<typeof DevAckListResponseSchema>;
