import { describe, expect, it } from "vitest";
import { createRecordingProcessRunner } from "@remoterelay/core";
import { SafeStorageSecretProtector, selectSecretProtector, type SafeStorageLike } from "./safe-storage-protector.js";

function fakeSafeStorage(available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`enc:${Buffer.from(plain).toString("base64")}`, "utf8"),
    decryptString: (encrypted) => Buffer.from(encrypted.toString("utf8").slice(4), "base64").toString("utf8"),
  };
}

describe("SafeStorageSecretProtector", () => {
  it("round-trips bytes through safeStorage and never stores plaintext", async () => {
    const protector = new SafeStorageSecretProtector({ safeStorage: fakeSafeStorage() });
    const secret = new TextEncoder().encode('{"token":"s3cret"}');
    const cipher = await protector.protect(secret);
    expect(Buffer.from(cipher).toString("utf8")).not.toContain("s3cret");
    expect(new TextDecoder().decode(await protector.unprotect(cipher))).toBe('{"token":"s3cret"}');
    expect(protector.kind).toBe("safe_storage");
  });

  it("refuses to protect when encryption is unavailable", async () => {
    const protector = new SafeStorageSecretProtector({ safeStorage: fakeSafeStorage(false) });
    expect(await protector.isAvailable()).toBe(false);
    await expect(protector.protect(new Uint8Array([1]))).rejects.toThrow("SAFE_STORAGE_UNAVAILABLE");
  });
});

describe("selectSecretProtector", () => {
  const base = { platform: "linux", dataDir: "/tmp/rr-test", runner: createRecordingProcessRunner() };

  it("prefers safeStorage when available", () => {
    expect(selectSecretProtector({ ...base, safeStorage: fakeSafeStorage(), env: {} }).kind).toBe("safe_storage");
  });

  it("falls back to the core factory when safeStorage is unavailable", () => {
    expect(selectSecretProtector({ ...base, safeStorage: fakeSafeStorage(false), env: {} }).kind).toBe("file");
    expect(selectSecretProtector({ ...base, platform: "win32", safeStorage: fakeSafeStorage(false), env: {} }).kind).toBe("dpapi");
  });

  it("honours an explicit non-safeStorage backend", () => {
    const env = { REMOTERELAY_SECRET_BACKEND: "file" };
    expect(selectSecretProtector({ ...base, safeStorage: fakeSafeStorage(), env }).kind).toBe("file");
  });
});
