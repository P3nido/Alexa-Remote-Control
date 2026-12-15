import { z } from "zod";
import { JsonObjectSchema } from "./json.js";
import { PowerStateInfoSchema, SensorEntrySchema } from "./alexa-mqtt.js";
import { CloudPlatformSchema, SourcePreviewSchema } from "./desktop-config.js";

/**
 * Home Assistant local bridge: HTTP on 127.0.0.1 only (default port 8793).
 * Pairing: the desktop UI shows a short-lived 6-digit pairing code; the HA custom
 * integration exchanges it for a long-lived bearer token. All other routes need
 * `Authorization: Bearer <token>`.
 */
export const HA_BRIDGE_ROUTES = {
  health: "/ha/v1/health",
  pairingExchange: "/ha/v1/pairing/exchange",
  device: "/ha/v1/device",
  commands: "/ha/v1/commands",
} as const;

/** Pairing code lifetime. */
export const HA_PAIRING_CODE_TTL_SECONDS = 600;

export const HaHealthResponseSchema = z.object({
  ok: z.literal(true),
  service: z.literal("remoterelay-ha-bridge"),
  version: z.string(),
  paired: z.boolean(),
});
export type HaHealthResponse = z.infer<typeof HaHealthResponseSchema>;

export const HaPairingExchangeRequestSchema = z.object({
  pairingCode: z.string().regex(/^\d{6}$/),
  clientName: z.string().min(1).max(80),
});
export type HaPairingExchangeRequest = z.infer<typeof HaPairingExchangeRequestSchema>;

export const HaPairingExchangeResponseSchema = z.object({
  token: z.string().min(32),
  deviceId: z.string(),
});
export type HaPairingExchangeResponse = z.infer<typeof HaPairingExchangeResponseSchema>;

export const HaDeviceResponseSchema = z.object({
  deviceId: z.string(),
  displayName: z.string(),
  platform: CloudPlatformSchema,
  powerState: PowerStateInfoSchema,
  sensors: z.array(SensorEntrySchema),
  sources: z.array(SourcePreviewSchema),
  activeSourceId: z.number().int().positive(),
});
export type HaDeviceResponse = z.infer<typeof HaDeviceResponseSchema>;

/** Only these internal commands may be sent from Home Assistant. */
export const HA_ALLOWED_COMMANDS = ["power.off", "source.selection.set", "remote.key.execute", "ui.app.launch"] as const;
export type HaAllowedCommand = (typeof HA_ALLOWED_COMMANDS)[number];

export const HaCommandRequestSchema = z.object({
  commandName: z.enum(HA_ALLOWED_COMMANDS),
  args: JsonObjectSchema.default({}),
});
export type HaCommandRequest = z.infer<typeof HaCommandRequestSchema>;
/** Response body of POST /ha/v1/commands: ServiceCommandResult (routing.ts). */
