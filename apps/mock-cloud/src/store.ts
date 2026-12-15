import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import {
  CloudPlatformSchema,
  PLAN_LIMITS,
  PRO_TRIAL_DURATION_SECONDS,
  SubscriptionPlanSchema,
  SubscriptionStatusSchema,
  type AlexaCommandAck,
  type Clock,
  type CloudDevice,
  type CloudLicense,
  type DeviceTokenPendingError,
  type DeviceUpsertRequestSchema,
  type KnownPlan,
  type ProvisionFinalizeResponse,
  type SubscriptionPlan,
  type SubscriptionStatus,
  type TelemetryMessage,
  type TokenResponse,
} from "@remoterelay/shared";
import { MockCloudError } from "./errors.js";
import { DEVICE_ID_PATTERN, createId, hashPassword, normalizeMac, randomToken, safeEqual, verifyPasswordHash } from "./util.js";

/* ------------------------------ persisted records ------------------------------ */

const UserRecordSchema = z.object({
  id: z.string(),
  email: z.string(),
  passwordHash: z.string(),
  displayName: z.string(),
  locale: z.string(),
  country: z.string().nullable(),
  region: z.string().nullable(),
  legalAcceptedAt: z.string().nullable(),
  legalAcceptedVersion: z.string().nullable(),
  createdAt: z.string(),
  plan: SubscriptionPlanSchema,
  status: SubscriptionStatusSchema,
  expiresAt: z.string().nullable(),
  trial: z.object({ startedAt: z.string(), endsAt: z.string() }).nullable(),
  trialUsed: z.boolean(),
  lastInteractionAt: z.string().nullable(),
  counters: z.record(z.number().int().nonnegative()),
});
export type UserRecord = z.infer<typeof UserRecordSchema>;

const DeviceRecordSchema = z.object({
  id: z.string(),
  ownerEmail: z.string(),
  displayName: z.string(),
  platform: CloudPlatformSchema,
  localIp: z.string().nullable(),
  macAddresses: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
  order: z.number().int(),
});
export type DeviceRecord = z.infer<typeof DeviceRecordSchema>;

const DeviceCredentialsSchema = z.object({
  deviceId: z.string(),
  thingName: z.string(),
  clientId: z.string(),
  username: z.string(),
  password: z.string(),
  certificateId: z.string(),
  certificateArn: z.string(),
  policyName: z.string(),
  attachedAt: z.string(),
  lastProvisionedAt: z.string(),
});
export type DeviceCredentialsRecord = z.infer<typeof DeviceCredentialsSchema>;

const PersistedStateSchema = z.object({
  version: z.literal(1),
  nextOrder: z.number().int(),
  users: z.array(UserRecordSchema),
  devices: z.array(DeviceRecordSchema),
  credentials: z.array(DeviceCredentialsSchema),
});

export interface SeedUser {
  email: string;
  password: string;
  plan: KnownPlan;
  status?: SubscriptionStatus;
  expiresAt?: string | null;
}

export interface ProvisionIntentRecord {
  intentId: string;
  deviceId: string;
  ownerEmail: string;
  nonce: string;
  expiresAtMs: number;
  normalizedMac: string;
  hostFingerprint: string;
  idempotencyKey: string;
  finalizeKey: string | null;
  result: ProvisionFinalizeResponse | null;
}

export interface RejectedMessage {
  kind: "ack" | "telemetry";
  topic: string;
  receivedAt: string;
  reason: string;
  payload: string;
}

export interface EffectivePlan {
  plan: SubscriptionPlan;
  status: SubscriptionStatus;
  expiresAt: string | null;
  trialActive: boolean;
  paidActive: boolean;
}

export type DevicePollResult =
  | { status: "ok"; tokens: TokenResponse }
  | { status: "pending"; reason: DeviceTokenPendingError }
  | { status: "invalid" };

type DeviceUpsertInput = z.output<typeof DeviceUpsertRequestSchema>;

const DEVICE_CODE_TTL_MS = 600_000;
const INTENT_TTL_MS = 600_000;
const REFRESH_TTL_MS = 30 * 86_400_000;
const MAX_ACKS = 500;
const MAX_TELEMETRY = 500;
const MAX_REJECTED = 100;
const SCOPE = "openid profile email";

interface SessionRecord {
  email: string;
  expiresAtMs: number;
}
interface DeviceCodeRecord {
  userCode: string;
  clientName: string;
  expiresAtMs: number;
  approvedEmail: string | null;
}

export function normalizeUserCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function pushCapped<T>(list: T[], item: T, max: number): void {
  list.push(item);
  if (list.length > max) {
    list.splice(0, list.length - max);
  }
}

/** In-memory state of the mock cloud with optional JSON persistence (users, devices, device credentials). */
export class MockStore {
  private readonly clock: Clock;
  private readonly tokenTtlSeconds: number;
  private readonly dataFile: string | null;
  private readonly users = new Map<string, UserRecord>();
  private readonly devices = new Map<string, DeviceRecord>();
  private readonly credentials = new Map<string, DeviceCredentialsRecord>();
  private readonly intents = new Map<string, ProvisionIntentRecord>();
  private readonly accessSessions = new Map<string, SessionRecord>();
  private readonly refreshSessions = new Map<string, SessionRecord>();
  private readonly deviceCodes = new Map<string, DeviceCodeRecord>();
  private readonly acks = new Map<string, AlexaCommandAck[]>();
  private readonly telemetry = new Map<string, TelemetryMessage[]>();
  private readonly rejected = new Map<string, RejectedMessage[]>();
  private nextOrder = 1;

  constructor(options: { clock: Clock; tokenTtlSeconds: number; dataFile: string | null }) {
    this.clock = options.clock;
    this.tokenTtlSeconds = options.tokenTtlSeconds;
    this.dataFile = options.dataFile;
    this.load();
  }

  /* ----------------------------- persistence ----------------------------- */

  private load(): void {
    if (!this.dataFile || !existsSync(this.dataFile)) {
      return;
    }
    try {
      const parsed = PersistedStateSchema.parse(JSON.parse(readFileSync(this.dataFile, "utf8")) as unknown);
      for (const user of parsed.users) this.users.set(user.email, user);
      for (const device of parsed.devices) this.devices.set(device.id, device);
      for (const creds of parsed.credentials) this.credentials.set(creds.deviceId, creds);
      this.nextOrder = parsed.nextOrder;
    } catch {
      // A corrupt data file is ignored: the mock starts empty and overwrites it on the next change.
    }
  }

  private persist(): void {
    if (!this.dataFile) {
      return;
    }
    const state: z.infer<typeof PersistedStateSchema> = {
      version: 1,
      nextOrder: this.nextOrder,
      users: [...this.users.values()],
      devices: [...this.devices.values()],
      credentials: [...this.credentials.values()],
    };
    mkdirSync(dirname(this.dataFile), { recursive: true });
    const tmp = `${this.dataFile}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
    renameSync(tmp, this.dataFile);
  }

  private nowMs(): number {
    return this.clock.now().getTime();
  }

  private nowIso(): string {
    return this.clock.now().toISOString();
  }

  /* -------------------------------- users -------------------------------- */

  addUser(seed: SeedUser): UserRecord {
    const email = seed.email.trim().toLowerCase();
    const existing = this.users.get(email);
    if (existing) {
      return existing;
    }
    const user: UserRecord = {
      id: createId("usr"),
      email,
      passwordHash: hashPassword(seed.password),
      displayName: email.split("@")[0] ?? email,
      locale: "en",
      country: null,
      region: null,
      legalAcceptedAt: null,
      legalAcceptedVersion: null,
      createdAt: this.nowIso(),
      plan: seed.plan,
      status: seed.status ?? "active",
      expiresAt: seed.expiresAt ?? null,
      trial: null,
      trialUsed: false,
      lastInteractionAt: null,
      counters: {},
    };
    this.users.set(email, user);
    this.persist();
    return user;
  }

  getUser(email: string): UserRecord | null {
    return this.users.get(email.trim().toLowerCase()) ?? null;
  }

  checkPassword(email: string, password: string): UserRecord | null {
    const user = this.getUser(email);
    if (!user) {
      // keep timing similar for unknown users
      verifyPasswordHash(password, hashPassword("unknown-user"));
      return null;
    }
    return verifyPasswordHash(password, user.passwordHash) ? user : null;
  }

  /** Applies a mutation and persists. */
  updateUser(user: UserRecord, mutate: (record: UserRecord) => void): UserRecord {
    mutate(user);
    this.persist();
    return user;
  }

  setPlan(email: string, plan: SubscriptionPlan, status: SubscriptionStatus, expiresAt: string | null): void {
    const user = this.getUser(email);
    if (!user) {
      throw new MockCloudError(404, "user_not_found", `Unknown user ${email}`);
    }
    this.updateUser(user, (record) => {
      record.plan = plan;
      record.status = status;
      record.expiresAt = expiresAt;
    });
  }

  /* ------------------------------ sessions -------------------------------- */

  issueTokens(user: UserRecord): TokenResponse {
    const now = this.nowMs();
    const accessToken = randomToken();
    const refreshToken = randomToken();
    this.accessSessions.set(accessToken, { email: user.email, expiresAtMs: now + this.tokenTtlSeconds * 1000 });
    this.refreshSessions.set(refreshToken, { email: user.email, expiresAtMs: now + REFRESH_TTL_MS });
    return this.tokenResponse(user, accessToken, refreshToken);
  }

  private tokenResponse(user: UserRecord, accessToken: string, refreshToken: string): TokenResponse {
    return {
      accessToken,
      refreshToken,
      idToken: randomToken(),
      tokenType: "Bearer",
      expiresIn: this.tokenTtlSeconds,
      scope: SCOPE,
      userEmail: user.email,
    };
  }

  authenticate(accessToken: string): UserRecord | null {
    const session = this.accessSessions.get(accessToken);
    if (!session) {
      return null;
    }
    if (session.expiresAtMs <= this.nowMs()) {
      this.accessSessions.delete(accessToken);
      return null;
    }
    return this.getUser(session.email);
  }

  /** The refresh token stays valid (no rotation) so the desktop app and the service can share it. */
  refresh(refreshToken: string): TokenResponse | null {
    const session = this.refreshSessions.get(refreshToken);
    if (!session || session.expiresAtMs <= this.nowMs()) {
      this.refreshSessions.delete(refreshToken);
      return null;
    }
    const user = this.getUser(session.email);
    if (!user) {
      return null;
    }
    const accessToken = randomToken();
    this.accessSessions.set(accessToken, { email: user.email, expiresAtMs: this.nowMs() + this.tokenTtlSeconds * 1000 });
    return this.tokenResponse(user, accessToken, refreshToken);
  }

  /* ---------------------------- device code flow --------------------------- */

  startDeviceCode(clientName: string): { deviceCode: string; userCode: string; expiresIn: number } {
    const deviceCode = randomToken(24);
    const raw = randomToken(8).toUpperCase().replace(/[^A-Z0-9]/g, "X").padEnd(8, "X").slice(0, 8);
    const userCode = `${raw.slice(0, 4)}-${raw.slice(4)}`;
    this.deviceCodes.set(deviceCode, {
      userCode,
      clientName,
      expiresAtMs: this.nowMs() + DEVICE_CODE_TTL_MS,
      approvedEmail: null,
    });
    return { deviceCode, userCode, expiresIn: DEVICE_CODE_TTL_MS / 1000 };
  }

  approveDeviceCode(userCode: string, user: UserRecord): "ok" | "not_found" | "expired" {
    const wanted = normalizeUserCode(userCode);
    for (const record of this.deviceCodes.values()) {
      if (normalizeUserCode(record.userCode) === wanted) {
        if (record.expiresAtMs <= this.nowMs()) {
          return "expired";
        }
        record.approvedEmail = user.email;
        return "ok";
      }
    }
    return "not_found";
  }

  pollDeviceCode(deviceCode: string): DevicePollResult {
    const record = this.deviceCodes.get(deviceCode);
    if (!record) {
      return { status: "invalid" };
    }
    if (record.expiresAtMs <= this.nowMs()) {
      this.deviceCodes.delete(deviceCode);
      return { status: "pending", reason: "expired_token" };
    }
    if (!record.approvedEmail) {
      return { status: "pending", reason: "authorization_pending" };
    }
    const user = this.getUser(record.approvedEmail);
    this.deviceCodes.delete(deviceCode);
    if (!user) {
      return { status: "pending", reason: "access_denied" };
    }
    return { status: "ok", tokens: this.issueTokens(user) };
  }

  pendingDeviceCodes(): Array<{ userCode: string; clientName: string; expiresAt: string }> {
    const now = this.nowMs();
    return [...this.deviceCodes.values()]
      .filter((record) => record.approvedEmail === null && record.expiresAtMs > now)
      .map((record) => ({
        userCode: record.userCode,
        clientName: record.clientName,
        expiresAt: new Date(record.expiresAtMs).toISOString(),
      }));
  }

  /* ------------------------------- licensing ------------------------------- */

  effectivePlan(user: UserRecord): EffectivePlan {
    const now = this.nowMs();
    const trialActive =
      user.plan === "free" && user.trial !== null && new Date(user.trial.endsAt).getTime() > now;
    let plan: SubscriptionPlan = user.plan;
    let status: SubscriptionStatus = user.status;
    let expiresAt = user.expiresAt;
    if (trialActive && user.trial) {
      plan = "pro";
      status = "trialing";
      expiresAt = user.trial.endsAt;
    }
    const paidActive =
      (plan === "pro" || plan === "ultimate") &&
      (status === "active" || status === "trialing") &&
      (expiresAt === null || new Date(expiresAt).getTime() > now);
    return { plan, status, expiresAt, trialActive, paidActive };
  }

  private limitsFor(user: UserRecord): { maxCustomSources: number; maxActiveDevices: number } {
    const effective = this.effectivePlan(user);
    const key: KnownPlan = effective.paidActive && (effective.plan === "pro" || effective.plan === "ultimate") ? effective.plan : "free";
    return PLAN_LIMITS[key];
  }

  maxActiveDevices(user: UserRecord): number {
    return this.limitsFor(user).maxActiveDevices;
  }

  license(user: UserRecord): CloudLicense {
    const effective = this.effectivePlan(user);
    const limits = this.limitsFor(user);
    const now = this.nowMs();
    return {
      plan: effective.plan,
      basePlan: user.plan,
      status: effective.status,
      expiresAt: effective.expiresAt,
      trial: user.trial
        ? {
            kind: "pro_trial",
            active: effective.trialActive,
            startedAt: user.trial.startedAt,
            endsAt: user.trial.endsAt,
            remainingSeconds: effective.trialActive
              ? Math.max(0, Math.ceil((new Date(user.trial.endsAt).getTime() - now) / 1000))
              : 0,
            basePlan: "free",
          }
        : null,
      trialUsed: user.trialUsed,
      maxActiveDevices: limits.maxActiveDevices,
      maxCustomSources: limits.maxCustomSources,
    };
  }

  startTrial(user: UserRecord): CloudLicense {
    if (user.plan !== "free") {
      throw new MockCloudError(409, "TRIAL_NOT_AVAILABLE", "The Pro trial is only available on the free plan");
    }
    if (user.trialUsed) {
      throw new MockCloudError(409, "TRIAL_ALREADY_USED", "The Pro trial was already used");
    }
    const startedAt = this.clock.now();
    this.updateUser(user, (record) => {
      record.trialUsed = true;
      record.trial = {
        startedAt: startedAt.toISOString(),
        endsAt: new Date(startedAt.getTime() + PRO_TRIAL_DURATION_SECONDS * 1000).toISOString(),
      };
    });
    return this.license(user);
  }

  /* -------------------------------- devices -------------------------------- */

  private ownedRecords(user: UserRecord): DeviceRecord[] {
    return [...this.devices.values()].filter((d) => d.ownerEmail === user.email).sort((a, b) => a.order - b.order);
  }

  listDevices(user: UserRecord): CloudDevice[] {
    const max = this.maxActiveDevices(user);
    return this.ownedRecords(user).map((record, index) => {
      const active = index < max;
      return {
        id: record.id,
        displayName: record.displayName,
        platform: record.platform,
        localIp: record.localIp,
        macAddresses: record.macAddresses,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        isActive: active,
        activationRank: index + 1,
        maxActiveDevices: max,
        disabledReason: active ? null : "DEVICE_DISABLED_BY_PLAN",
      };
    });
  }

  getDevice(user: UserRecord, deviceId: string): CloudDevice {
    const found = this.listDevices(user).find((d) => d.id === deviceId);
    if (!found) {
      throw new MockCloudError(404, "device_not_found", `Unknown device ${deviceId}`);
    }
    return found;
  }

  upsertDevice(user: UserRecord, pathId: string | null, input: DeviceUpsertInput): CloudDevice {
    const id = pathId ?? input.id ?? createId("dev");
    if (!DEVICE_ID_PATTERN.test(id)) {
      throw new MockCloudError(400, "invalid_request", "Device id may only contain letters, digits, '.', '_' and '-'");
    }
    const macs = [
      ...new Set(input.macAddresses.map((mac) => normalizeMac(mac)).filter((mac): mac is string => mac !== null)),
    ];
    const existing = this.devices.get(id);
    if (existing && existing.ownerEmail !== user.email) {
      throw new MockCloudError(409, "device_id_taken", "Device id belongs to another account");
    }
    const now = this.nowIso();
    if (existing) {
      existing.displayName = input.displayName;
      existing.platform = input.platform;
      if (input.localIp !== undefined) {
        existing.localIp = input.localIp;
      }
      existing.macAddresses = macs;
      existing.updatedAt = now;
    } else {
      this.devices.set(id, {
        id,
        ownerEmail: user.email,
        displayName: input.displayName,
        platform: input.platform,
        localIp: input.localIp ?? null,
        macAddresses: macs,
        createdAt: now,
        updatedAt: now,
        order: this.nextOrder++,
      });
    }
    this.persist();
    return this.getDevice(user, id);
  }

  /** Removes the device and everything derived from it. Returns the removed credentials (if any). */
  deleteDevice(user: UserRecord, deviceId: string): DeviceCredentialsRecord | null {
    const record = this.devices.get(deviceId);
    if (!record || record.ownerEmail !== user.email) {
      throw new MockCloudError(404, "device_not_found", `Unknown device ${deviceId}`);
    }
    this.devices.delete(deviceId);
    const creds = this.credentials.get(deviceId) ?? null;
    this.credentials.delete(deviceId);
    for (const [intentId, intent] of this.intents) {
      if (intent.deviceId === deviceId) this.intents.delete(intentId);
    }
    this.acks.delete(deviceId);
    this.telemetry.delete(deviceId);
    this.rejected.delete(deviceId);
    this.persist();
    return creds;
  }

  hasDevice(deviceId: string): boolean {
    return this.devices.has(deviceId);
  }

  deviceOwner(deviceId: string): UserRecord | null {
    const record = this.devices.get(deviceId);
    return record ? this.getUser(record.ownerEmail) : null;
  }

  /* ----------------------------- provisioning ------------------------------ */

  saveCredentials(creds: DeviceCredentialsRecord): void {
    this.credentials.set(creds.deviceId, creds);
    this.persist();
  }

  getCredentials(deviceId: string): DeviceCredentialsRecord | null {
    return this.credentials.get(deviceId) ?? null;
  }

  findCredentialsByClientId(clientId: string): DeviceCredentialsRecord | null {
    for (const creds of this.credentials.values()) {
      if (safeEqual(creds.clientId, clientId)) {
        return creds;
      }
    }
    return null;
  }

  findCredentialsByThing(thingName: string): DeviceCredentialsRecord | null {
    for (const creds of this.credentials.values()) {
      if (creds.thingName === thingName) {
        return creds;
      }
    }
    return null;
  }

  createIntent(input: {
    deviceId: string;
    ownerEmail: string;
    normalizedMac: string;
    hostFingerprint: string;
    idempotencyKey: string;
  }): ProvisionIntentRecord {
    const now = this.nowMs();
    for (const intent of this.intents.values()) {
      if (
        intent.deviceId === input.deviceId &&
        intent.ownerEmail === input.ownerEmail &&
        intent.idempotencyKey === input.idempotencyKey &&
        intent.expiresAtMs > now &&
        intent.result === null
      ) {
        return intent;
      }
    }
    const intent: ProvisionIntentRecord = {
      intentId: createId("intent"),
      nonce: randomToken(24),
      expiresAtMs: now + INTENT_TTL_MS,
      finalizeKey: null,
      result: null,
      ...input,
    };
    this.intents.set(intent.intentId, intent);
    return intent;
  }

  getIntent(intentId: string): ProvisionIntentRecord | null {
    return this.intents.get(intentId) ?? null;
  }

  /* --------------------------- acks and telemetry --------------------------- */

  recordAck(deviceId: string, ack: AlexaCommandAck): void {
    const list = this.acks.get(deviceId) ?? [];
    pushCapped(list, ack, MAX_ACKS);
    this.acks.set(deviceId, list);
  }

  listAcks(deviceId: string, commandId?: string): AlexaCommandAck[] {
    const list = this.acks.get(deviceId) ?? [];
    return commandId === undefined ? [...list] : list.filter((ack) => ack.commandId === commandId);
  }

  recordTelemetry(deviceId: string, message: TelemetryMessage): void {
    const list = this.telemetry.get(deviceId) ?? [];
    pushCapped(list, message, MAX_TELEMETRY);
    this.telemetry.set(deviceId, list);
  }

  listTelemetry(deviceId: string): TelemetryMessage[] {
    return [...(this.telemetry.get(deviceId) ?? [])];
  }

  recordRejected(deviceId: string, message: RejectedMessage): void {
    const list = this.rejected.get(deviceId) ?? [];
    pushCapped(list, message, MAX_REJECTED);
    this.rejected.set(deviceId, list);
  }

  listRejected(deviceId: string): RejectedMessage[] {
    return [...(this.rejected.get(deviceId) ?? [])];
  }
}
