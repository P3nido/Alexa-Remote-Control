import {
  ENV_VARS,
  type EnvBag,
  type ProcessRunner,
  type SecretProtector,
} from "@remoterelay/shared";
import { createSecretProtector } from "@remoterelay/core";

/** The slice of electron's safeStorage used here. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/** SecretProtector backed by the OS keychain through Electron's safeStorage. */
export class SafeStorageSecretProtector implements SecretProtector {
  readonly kind = "safe_storage" as const;
  private readonly storage: SafeStorageLike;

  constructor(options: { safeStorage: SafeStorageLike }) {
    this.storage = options.safeStorage;
  }

  async isAvailable(): Promise<boolean> {
    return this.storage.isEncryptionAvailable();
  }

  async protect(plain: Uint8Array): Promise<Uint8Array> {
    if (!this.storage.isEncryptionAvailable()) {
      throw new Error("SAFE_STORAGE_UNAVAILABLE");
    }
    // The payload is JSON produced by EncryptedJsonStore, so it round-trips through a UTF-8 string.
    return new Uint8Array(this.storage.encryptString(Buffer.from(plain).toString("utf8")));
  }

  async unprotect(cipher: Uint8Array): Promise<Uint8Array> {
    if (!this.storage.isEncryptionAvailable()) {
      throw new Error("SAFE_STORAGE_UNAVAILABLE");
    }
    return new Uint8Array(Buffer.from(this.storage.decryptString(Buffer.from(cipher)), "utf8"));
  }
}

export interface SelectSecretProtectorOptions {
  safeStorage: SafeStorageLike;
  env: EnvBag;
  platform: string;
  dataDir: string;
  runner: ProcessRunner;
}

/**
 * safeStorage when the OS offers it and no other backend was requested explicitly;
 * otherwise the core factory (dpapi on Windows, key file elsewhere).
 */
export function selectSecretProtector(options: SelectSecretProtectorOptions): SecretProtector {
  const requested = options.env[ENV_VARS.SECRET_BACKEND]?.trim().toLowerCase();
  const wantsSafeStorage = !requested || requested === "safe_storage";
  if (wantsSafeStorage && options.safeStorage.isEncryptionAvailable()) {
    return new SafeStorageSecretProtector({ safeStorage: options.safeStorage });
  }
  const env: EnvBag = requested === "safe_storage" ? { ...options.env, [ENV_VARS.SECRET_BACKEND]: undefined } : options.env;
  return createSecretProtector({ env, platform: options.platform, dataDir: options.dataDir, runner: options.runner });
}
