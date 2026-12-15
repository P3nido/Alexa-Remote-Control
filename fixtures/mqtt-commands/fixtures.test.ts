import { describe, expect, it } from "vitest";
import { ALEXA_ACTIONS, ALEXA_DECODE_ERROR_CODES, AlexaCommandWireSchema } from "@remoterelay/shared";
import { INVALID_COMMANDS, OVERSIZED_META_COMMAND, VALID_COMMANDS } from "./index.js";

describe("mqtt command fixtures", () => {
  it.each(ALEXA_ACTIONS)("VALID_COMMANDS[%s] passes AlexaCommandWireSchema", (action) => {
    const command = VALID_COMMANDS[action];
    expect(command.action).toBe(action);
    expect(AlexaCommandWireSchema.safeParse(command).success).toBe(true);
  });

  it("VALID_COMMANDS covers every Alexa action", () => {
    expect(Object.keys(VALID_COMMANDS).sort()).toEqual([...ALEXA_ACTIONS].sort());
  });

  it("INVALID_COMMANDS covers every decode error code", () => {
    const covered = new Set(INVALID_COMMANDS.map((fixture) => fixture.expectedErrorCode));
    for (const code of ALEXA_DECODE_ERROR_CODES) {
      expect(covered.has(code), code).toBe(true);
    }
  });

  it("INVALID_COMMANDS only uses known error codes and unique names", () => {
    const known = new Set<string>(ALEXA_DECODE_ERROR_CODES);
    const names = new Set<string>();
    for (const fixture of INVALID_COMMANDS) {
      expect(known.has(fixture.expectedErrorCode), fixture.name).toBe(true);
      expect(names.has(fixture.name), fixture.name).toBe(false);
      names.add(fixture.name);
    }
  });

  it("OVERSIZED_META_COMMAND exceeds the sanitizer limits", () => {
    const payload = OVERSIZED_META_COMMAND.payload ?? {};
    expect(Object.keys(payload).length).toBeGreaterThanOrEqual(40);
    expect(JSON.stringify(payload).length).toBeGreaterThan(2000);
    expect(AlexaCommandWireSchema.safeParse(OVERSIZED_META_COMMAND).success).toBe(true);
  });
});
