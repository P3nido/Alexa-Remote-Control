import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { SecretProtector } from "@remoterelay/shared";
import { isNotFound } from "../config/atomicFile.js";

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** AES-256-GCM with a 32-byte key file. Blob layout: iv(12) | tag(16) | ciphertext. */
export class FileKeySecretProtector implements SecretProtector {
  readonly kind = "file" as const;
  private readonly keyPath: string;
  private keyPromise: Promise<Buffer> | null = null;

  constructor(options: { keyFilePath: string }) {
    this.keyPath = options.keyFilePath;
  }

  async isAvailable(): Promise<boolean> {
    try {
      await this.getKey();
      return true;
    } catch {
      return false;
    }
  }

  async protect(plain: Uint8Array): Promise<Uint8Array> {
    const key = await this.getKey();
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  async unprotect(cipher: Uint8Array): Promise<Uint8Array> {
    if (cipher.length < IV_BYTES + TAG_BYTES) {
      throw new Error("SECRET_CIPHERTEXT_TOO_SHORT");
    }
    const key = await this.getKey();
    const buffer = Buffer.from(cipher);
    const decipher = createDecipheriv("aes-256-gcm", key, buffer.subarray(0, IV_BYTES));
    decipher.setAuthTag(buffer.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(buffer.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
  }

  private getKey(): Promise<Buffer> {
    if (!this.keyPromise) {
      this.keyPromise = this.loadOrCreateKey().catch((error: unknown) => {
        this.keyPromise = null;
        throw error;
      });
    }
    return this.keyPromise;
  }

  private async loadOrCreateKey(): Promise<Buffer> {
    try {
      const existing = await fs.readFile(this.keyPath);
      if (existing.length !== KEY_BYTES) {
        throw new Error("SECRET_KEY_FILE_INVALID");
      }
      return existing;
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
    await fs.mkdir(path.dirname(this.keyPath), { recursive: true });
    const key = randomBytes(KEY_BYTES);
    try {
      // "wx": never overwrite a key another process created in the meantime
      await fs.writeFile(this.keyPath, key, { mode: 0o600, flag: "wx" });
      return key;
    } catch (error) {
      if ((error as { code?: unknown }).code === "EEXIST") {
        return fs.readFile(this.keyPath);
      }
      throw error;
    }
  }
}
