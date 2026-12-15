import { z } from "zod";
import {
  SubscriptionPlanSchema,
  SubscriptionStatusSchema,
  SubscriptionTrialSchema,
  type KnownPlan,
  type SubscriptionPlan,
  type SubscriptionStatus,
  type SubscriptionTrial,
} from "./desktop-config.js";

/**
 * Client-side plan gating model. The client check is UX only; the mock cloud enforces
 * the same rules server-side (device activation window, provisioning requires paid plan).
 */
export const PLAN_FEATURES = [
  /** Alexa remote control (MQTT commands other than power state) */
  "alexa_remote_control",
  /** power.off / shutdown / hibernate / suspend from any ecosystem */
  "remote_shutdown",
  /** custom remote bindings / shortcuts / terminal commands */
  "custom_actions",
  /** HomeKit, Matter, Home Assistant bridge */
  "paid_integrations",
  /** camera snapshot / live view (Alexa + HomeKit) */
  "camera_streaming",
  /** custom sensors */
  "custom_sensors",
] as const;
export type PlanFeature = (typeof PLAN_FEATURES)[number];

export const PLAN_FEATURE_MATRIX: Readonly<Record<KnownPlan, readonly PlanFeature[]>> = {
  free: [],
  pro: [
    "alexa_remote_control",
    "remote_shutdown",
    "custom_actions",
    "paid_integrations",
    "camera_streaming",
    "custom_sensors",
  ],
  ultimate: [
    "alexa_remote_control",
    "remote_shutdown",
    "custom_actions",
    "paid_integrations",
    "camera_streaming",
    "custom_sensors",
  ],
};

/** Per-plan limits. maxActiveDevices values are what the mock cloud returns (real values are server-side). */
export const PLAN_LIMITS: Readonly<Record<KnownPlan, { maxCustomSources: number; maxActiveDevices: number }>> = {
  free: { maxCustomSources: 20, maxActiveDevices: 1 },
  pro: { maxCustomSources: 20, maxActiveDevices: 3 },
  ultimate: { maxCustomSources: 40, maxActiveDevices: 10 },
};

export const LICENSE_BLOCK_REASONS = [
  "NOT_AUTHENTICATED",
  "PLAN_REQUIRED",
  "SUBSCRIPTION_EXPIRED",
  "SUBSCRIPTION_INACTIVE",
  "DEVICE_DISABLED_BY_PLAN",
] as const;
export type LicenseBlockReason = (typeof LICENSE_BLOCK_REASONS)[number];

/** Derived (never persisted) license view computed by core/policy `resolveLicenseState`. */
export interface LicenseState {
  /** effective plan (trial-aware): "pro" while a free user's Pro trial is running */
  plan: SubscriptionPlan;
  basePlan: SubscriptionPlan;
  status: SubscriptionStatus;
  /** paid plan AND status active|trialing AND inside expiresAt window */
  paidActive: boolean;
  expiresAt: string | null;
  trial: SubscriptionTrial | null;
  trialActive: boolean;
  maxCustomSources: number;
  features: PlanFeature[];
  /** null when every paid feature is usable */
  blockedReason: LicenseBlockReason | null;
}

/** Subset of DesktopConfig that licensing reads/writes. */
export interface SubscriptionFields {
  subscriptionActive: boolean;
  subscriptionPlan: SubscriptionPlan;
  subscriptionEffectivePlan: SubscriptionPlan;
  subscriptionStatus: SubscriptionStatus;
  subscriptionExpiresAt: string | null;
  subscriptionTrial: SubscriptionTrial | null;
  maxCustomSources: number;
}

export const SubscriptionFieldsSchema = z.object({
  subscriptionActive: z.boolean(),
  subscriptionPlan: SubscriptionPlanSchema,
  subscriptionEffectivePlan: SubscriptionPlanSchema,
  subscriptionStatus: SubscriptionStatusSchema,
  subscriptionExpiresAt: z.string().nullable(),
  subscriptionTrial: SubscriptionTrialSchema.nullable(),
  maxCustomSources: z.number().int().positive(),
});
