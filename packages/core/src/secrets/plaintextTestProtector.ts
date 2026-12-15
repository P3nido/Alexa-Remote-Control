import type { SecretProtector } from "@remoterelay/shared";

/** Identity "encryption". Tests only. */
export class PlaintextTestProtector implements SecretProtector {
  readonly kind = "plaintext_test" as const;

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async protect(plain: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(plain);
  }

  async unprotect(cipher: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(cipher);
  }
}
