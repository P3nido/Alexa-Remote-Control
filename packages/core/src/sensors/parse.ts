import type { CustomSensorType } from "@remoterelay/shared";

const TRUE_WORDS = new Set(["1", "true", "on", "yes", "open", "detected"]);
const FALSE_WORDS = new Set(["0", "false", "off", "no", "closed"]);

/** Interprets a custom sensor's stdout. Returns null when it cannot be understood. */
export function parseCustomSensorOutput(type: CustomSensorType, stdout: string): number | boolean | null {
  if (type === "number") {
    const match = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(stdout);
    if (!match) {
      return null;
    }
    const value = Number(match[0]);
    return Number.isFinite(value) ? value : null;
  }
  const word = stdout.trim().toLowerCase();
  if (TRUE_WORDS.has(word)) {
    return true;
  }
  if (FALSE_WORDS.has(word)) {
    return false;
  }
  return null;
}
