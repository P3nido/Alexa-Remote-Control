import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExecutionResult, ProcessRunner } from "@remoterelay/shared";
import {
  DpapiSecretProtector,
  EncryptedJsonStore,
  FileKeySecretProtector,
  PlaintextTestProtector,
  createSecretProtector,
} from "./index.js";
import { NodeProcessRunner } from "../power/process-runner.js";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "rr-secrets-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
const text = (b: Uint8Array): string => new TextDecoder().decode(b);

describe("FileKeySecretProtector", () => {
  it("round trips and reuses one key file", async () => {
    const keyFile = path.join(dir, "k", "secret.key");
    const a = new FileKeySecretProtector({ keyFilePath: keyFile });
    const cipher = await a.protect(bytes("hello"));
    expect(text(cipher)).not.toContain("hello");
    expect(text(await a.unprotect(cipher))).toBe("hello");
    const keyBefore = await fs.readFile(keyFile);
    expect(keyBefore).toHaveLength(32);
    const b = new FileKeySecretProtector({ keyFilePath: keyFile });
    expect(text(await b.unprotect(cipher))).toBe("hello");
    expect((await fs.readFile(keyFile)).equals(keyBefore)).toBe(true);
    expect(await b.isAvailable()).toBe(true);
  });
  it("throws on tampered ciphertext and short input", async () => {
    const p = new FileKeySecretProtector({ keyFilePath: path.join(dir, "secret.key") });
    const cipher = await p.protect(bytes("data"));
    const tampered = new Uint8Array(cipher);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
    await expect(p.unprotect(tampered)).rejects.toThrow();
    await expect(p.unprotect(new Uint8Array(5))).rejects.toThrow();
  });
});

describe("EncryptedJsonStore", () => {
  const parse = (raw: unknown): { v: number } => raw as { v: number };
  it("round trips, writes the envelope, and clears", async () => {
    const file = path.join(dir, "s.json");
    const store = new EncryptedJsonStore({
      filePath: file,
      protector: new FileKeySecretProtector({ keyFilePath: path.join(dir, "k") }),
      parse,
    });
    expect(await store.load()).toBeNull();
    await store.save({ v: 42 });
    const envelope = JSON.parse(await fs.readFile(file, "utf8")) as { v: number; kind: string; data: string };
    expect(envelope).toMatchObject({ v: 1, kind: "file" });
    expect(await store.load()).toEqual({ v: 42 });
    await store.clear();
    expect(await store.load()).toBeNull();
  });
  it("rejects tampered data and kind mismatches", async () => {
    const file = path.join(dir, "s.json");
    const protector = new FileKeySecretProtector({ keyFilePath: path.join(dir, "k") });
    const store = new EncryptedJsonStore({ filePath: file, protector, parse });
    await store.save({ v: 1 });
    const env = JSON.parse(await fs.readFile(file, "utf8")) as { v: number; kind: string; data: string };
    const raw = Buffer.from(env.data, "base64");
    raw[raw.length - 1] = (raw[raw.length - 1] ?? 0) ^ 1;
    await fs.writeFile(file, JSON.stringify({ ...env, data: raw.toString("base64") }));
    await expect(store.load()).rejects.toThrow();
    const other = new EncryptedJsonStore({ filePath: file, protector: new PlaintextTestProtector(), parse });
    await expect(other.load()).rejects.toThrow(/KIND_MISMATCH/);
  });
});

describe("DpapiSecretProtector", () => {
  function recorder(
    stdout: string,
  ): ProcessRunner & { calls: Array<{ file: string; args: readonly string[]; stdin: string | undefined }> } {
    const calls: Array<{ file: string; args: readonly string[]; stdin: string | undefined }> = [];
    return {
      calls,
      async run(file, args, options): Promise<ExecutionResult> {
        calls.push({ file, args, stdin: options?.stdin });
        return { status: "completed", exitCode: 0, stdout, stderr: "" };
      },
    };
  }
  it("builds powershell invocations with base64 in and out", async () => {
    const runner = recorder(`${Buffer.from("OUT").toString("base64")}\r\n`);
    const p = new DpapiSecretProtector({ runner, scope: "LocalMachine", platform: "win32" });
    const out = await p.protect(bytes("abc"));
    expect(text(out)).toBe("OUT");
    const call = runner.calls[0];
    expect(call?.file).toBe("powershell.exe");
    expect(call?.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-Command"]);
    const script = call?.args[3] ?? "";
    expect(script).toContain("System.Security");
    expect(script).toContain("ProtectedData]::Protect");
    expect(script).toContain("DataProtectionScope]::LocalMachine");
    // the payload goes over stdin, never on the command line
    expect(call?.args.join(" ")).not.toContain(Buffer.from("abc").toString("base64"));
    expect(call?.stdin).toBe(Buffer.from("abc").toString("base64"));
    await p.unprotect(bytes("x"));
    expect(runner.calls[1]?.args[3]).toContain("ProtectedData]::Unprotect");
  });
  it("defaults to CurrentUser and fails on bad runner output", async () => {
    const runner = recorder("not base64!!");
    const p = new DpapiSecretProtector({ runner, platform: "win32" });
    await expect(p.protect(bytes("a"))).rejects.toThrow();
    expect(runner.calls[0]?.args[3]).toContain("::CurrentUser");
  });
  it("is unavailable off windows", async () => {
    const p = new DpapiSecretProtector({ runner: recorder(""), platform: "linux" });
    expect(await p.isAvailable()).toBe(false);
    await expect(p.protect(bytes("a"))).rejects.toThrow("DPAPI_UNAVAILABLE");
  });
  it.skipIf(process.platform !== "win32")("real round trip on windows", async () => {
    const p = new DpapiSecretProtector({ runner: new NodeProcessRunner() });
    const cipher = await p.protect(bytes("secret"));
    expect(text(await p.unprotect(cipher))).toBe("secret");
  });
});

describe("createSecretProtector", () => {
  const runner: ProcessRunner = {
    run: async () => ({ status: "completed", exitCode: 0, stdout: "", stderr: "" }),
  };
  it("picks defaults per platform", () => {
    expect(createSecretProtector({ platform: "win32", dataDir: dir, runner }).kind).toBe("dpapi");
    expect(createSecretProtector({ platform: "linux", dataDir: dir, runner }).kind).toBe("file");
  });
  it("prefers explicit backend, then env", () => {
    expect(
      createSecretProtector({
        backend: "plaintext_test",
        env: { REMOTERELAY_SECRET_BACKEND: "file" },
        platform: "win32",
        dataDir: dir,
        runner,
      }).kind,
    ).toBe("plaintext_test");
    expect(
      createSecretProtector({ env: { REMOTERELAY_SECRET_BACKEND: "file" }, platform: "win32", dataDir: dir, runner }).kind,
    ).toBe("file");
  });
  it("rejects safe_storage and unknown backends", () => {
    expect(() => createSecretProtector({ backend: "safe_storage", platform: "linux", dataDir: dir, runner })).toThrow();
    expect(() =>
      createSecretProtector({ env: { REMOTERELAY_SECRET_BACKEND: "nope" }, platform: "linux", dataDir: dir, runner }),
    ).toThrow(/UNKNOWN/);
  });
});
