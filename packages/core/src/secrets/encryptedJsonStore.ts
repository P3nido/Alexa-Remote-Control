import fs from "node:fs/promises";
import { z } from "zod";
import type { SecretProtector, SecureStore } from "@remoterelay/shared";
import { isNotFound, writeFileAtomic } from "../config/atomicFile.js";

const EnvelopeSchema = z.object({
  v: z.literal(1),
  kind: z.string(),
  data: z.string(),
});

export interface EncryptedJsonStoreOptions<T> {
  filePath: string;
  protector: SecretProtector;
  parse: (raw: unknown) => T;
}

/** File layout: {"v":1,"kind":<protector.kind>,"data":"<base64 of protected JSON>"}. */
export class EncryptedJsonStore<T> implements SecureStore<T> {
  private readonly filePath: string;
  private readonly protector: SecretProtector;
  private readonly parse: (raw: unknown) => T;

  constructor(options: EncryptedJsonStoreOptions<T>) {
    this.filePath = options.filePath;
    this.protector = options.protector;
    this.parse = options.parse;
  }

  async load(): Promise<T | null> {
    let text: string;
    try {
      text = await fs.readFile(this.filePath, "utf8");
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    }
    const envelope = EnvelopeSchema.parse(JSON.parse(text) as unknown);
    if (envelope.kind !== this.protector.kind) {
      throw new Error(`SECRET_KIND_MISMATCH: stored=${envelope.kind} active=${this.protector.kind}`);
    }
    const plain = await this.protector.unprotect(new Uint8Array(Buffer.from(envelope.data, "base64")));
    return this.parse(JSON.parse(Buffer.from(plain).toString("utf8")) as unknown);
  }

  async save(value: T): Promise<void> {
    const plain = new Uint8Array(Buffer.from(JSON.stringify(value), "utf8"));
    const cipher = await this.protector.protect(plain);
    const envelope = { v: 1, kind: this.protector.kind, data: Buffer.from(cipher).toString("base64") };
    await writeFileAtomic(this.filePath, `${JSON.stringify(envelope)}\n`, 0o600);
  }

  async clear(): Promise<void> {
    await fs.rm(this.filePath, { force: true });
  }
}
