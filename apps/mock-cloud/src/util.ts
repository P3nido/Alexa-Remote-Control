import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import type { Logger } from "@remoterelay/shared";

/** `${prefix}-${uuid}` (re-implemented locally: the mock cloud must not import core). */
export function createId(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === "string" ? error : JSON.stringify(error);
}

export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** Simple console logger used by the CLI entry points. */
export function createConsoleLogger(scope: string): Logger {
  const line = (level: string, message: string): string => `[${new Date().toISOString()}] ${level} [${scope}] ${message}`;
  return {
    debug: () => undefined,
    info: (message) => console.log(line("INFO", message)),
    warn: (message) => console.warn(line("WARN", message)),
    error: (message) => console.error(line("ERROR", message)),
  };
}

const SCRYPT_OPTIONS = { N: 4096, r: 8, p: 1 } as const;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32, SCRYPT_OPTIONS);
  return `${salt.toString("base64")}:${hash.toString("base64")}`;
}

export function verifyPasswordHash(password: string, stored: string): boolean {
  const [saltB64, hashB64] = stored.split(":");
  if (!saltB64 || !hashB64) {
    return false;
  }
  const expected = Buffer.from(hashB64, "base64");
  const actual = scryptSync(password, Buffer.from(saltB64, "base64"), expected.length, SCRYPT_OPTIONS);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** Constant-time string comparison (digests are compared so lengths never leak). */
export function safeEqual(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

/** Normalizes `aa-bb-cc-dd-ee-ff`, `aabbccddeeff`, ... to `AA:BB:CC:DD:EE:FF`; null when invalid. */
export function normalizeMac(raw: string): string | null {
  const hex = raw.trim().replace(/[:\-.]/g, "").toUpperCase();
  if (!/^[0-9A-F]{12}$/.test(hex)) {
    return null;
  }
  return hex.match(/.{2}/g)?.join(":") ?? null;
}

export function topicsForThing(thingName: string): { command: string; ack: string; telemetry: string } {
  const base = `rr/v1/devices/${thingName}`;
  return { command: `${base}/command`, ack: `${base}/ack`, telemetry: `${base}/telemetry` };
}

/** Device ids end up inside MQTT topics, so only a conservative alphabet is accepted. */
export const DEVICE_ID_PATTERN = /^[A-Za-z0-9._-]{1,120}$/;
