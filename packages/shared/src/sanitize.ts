/**
 * Tiny, isomorphic sanitizing helpers shared by core, mock-cloud and renderer.
 * Every untrusted value entering the system goes through these (or a zod schema).
 */
import { COMMAND_LIMITS } from "./constants.js";
import type { JsonObject, JsonValue } from "./json.js";

export interface MetaLimits {
  maxMetaDepth: number;
  maxMetaKeys: number;
  maxMetaItems: number;
  maxTextLength: number;
  maxMetaKeyLength: number;
}

/**
 * Bounded deep-copy of an untrusted value into JSON:
 * depth > maxMetaDepth -> null; arrays capped at maxMetaItems; objects capped at maxMetaKeys
 * (keys trimmed to maxMetaKeyLength, empty key -> "field"); strings trimmed to maxTextLength;
 * non-finite numbers -> null; anything else -> its String() trimmed.
 */
export function sanitizeMetaValue(value: unknown, depth = 0, limits: MetaLimits = COMMAND_LIMITS): JsonValue {
  if (depth > limits.maxMetaDepth) {
    return null;
  }
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    return sanitizeText(value, limits.maxTextLength);
  }
  if (Array.isArray(value)) {
    return value.slice(0, limits.maxMetaItems).map((item) => sanitizeMetaValue(item, depth + 1, limits));
  }
  if (typeof value === "object") {
    const next: JsonObject = {};
    for (const [key, entry] of Object.entries(value).slice(0, limits.maxMetaKeys)) {
      next[sanitizeText(key, limits.maxMetaKeyLength) || "field"] = sanitizeMetaValue(entry, depth + 1, limits);
    }
    return next;
  }
  return sanitizeText(String(value), limits.maxTextLength);
}

/** sanitizeMetaValue for a value that must be an object; non-objects -> {}. */
export function sanitizeMetaObject(value: unknown, limits: MetaLimits = COMMAND_LIMITS): JsonObject {
  if (!isRecord(value)) {
    return {};
  }
  const sanitized = sanitizeMetaValue(value, 0, limits);
  return isRecord(sanitized) ? (sanitized as JsonObject) : {};
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Non-strings become "". Strings are trimmed and truncated to maxLength. */
export function sanitizeText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim().slice(0, Math.max(0, maxLength));
}

/** Same as sanitizeText but returns null for empty results. */
export function sanitizeNullableText(value: unknown, maxLength: number): string | null {
  const text = sanitizeText(value, maxLength);
  return text.length > 0 ? text : null;
}

/** Parses any Date.parse-able string and re-emits canonical ISO; otherwise null. */
export function normalizeIsoDate(value: unknown): string | null {
  const text = sanitizeText(value, 80);
  if (!text) {
    return null;
  }
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Accepts integers >= 1 given as number or numeric string; otherwise null. */
export function normalizePositiveInteger(value: unknown): number | null {
  let candidate = Number.NaN;
  if (typeof value === "number") {
    candidate = value;
  } else if (typeof value === "string" && value.trim() !== "") {
    candidate = Number(value.trim());
  }
  return Number.isInteger(candidate) && candidate >= 1 ? candidate : null;
}

/** Parses an integer and clamps to [min, max]; non-numeric input yields fallback. */
export function clampInteger(raw: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof raw === "number" ? Math.trunc(raw) : Number.parseInt(String(raw ?? "").trim(), 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}

/**
 * Normalizes a MAC address to upper-case colon form "AA:BB:CC:DD:EE:FF".
 * Accepts ':' '-' '.' or no separators. Rejects all-zero and broadcast addresses.
 */
export function normalizeMacAddress(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const hex = value.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  if (hex.length !== 12 || hex === "000000000000" || hex === "FFFFFFFFFFFF") {
    return null;
  }
  const pairs: string[] = [];
  for (let index = 0; index < 12; index += 2) {
    pairs.push(hex.slice(index, index + 2));
  }
  return pairs.join(":");
}

/** Normalizes + de-duplicates a list of MAC addresses, preserving order, capped at max. */
export function normalizeMacAddressList(values: unknown, max: number): string[] {
  if (!Array.isArray(values)) {
    return [];
  }
  const seen = new Set<string>();
  for (const value of values) {
    const mac = normalizeMacAddress(value);
    if (mac && !seen.has(mac)) {
      seen.add(mac);
      if (seen.size >= max) {
        break;
      }
    }
  }
  return [...seen];
}

/** Coerces common truthy/falsy encodings; returns fallback if undecidable. */
export function toBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value !== 0;
  }
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "true" || text === "on" || text === "1" || text === "yes") {
      return true;
    }
    if (text === "false" || text === "off" || text === "0" || text === "no") {
      return false;
    }
  }
  return fallback;
}
