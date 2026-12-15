import { APP_LOCK } from "@remoterelay/shared";

export function validateAppLockPassword(password: string, confirmation: string): "TOO_SHORT" | "MISMATCH" | null {
  if (password.length < APP_LOCK.minPasswordLength) {
    return "TOO_SHORT";
  }
  if (password !== confirmation) {
    return "MISMATCH";
  }
  return null;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array | null {
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function derive(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const subtle = globalThis.crypto.subtle;
  const key = await subtle.importKey("raw", new TextEncoder().encode(password), APP_LOCK.kdf, false, ["deriveBits"]);
  const bits = await subtle.deriveBits(
    { name: APP_LOCK.kdf, hash: APP_LOCK.hash, salt: new Uint8Array(salt), iterations: APP_LOCK.iterations },
    key,
    APP_LOCK.keyBytes * 8,
  );
  return new Uint8Array(bits);
}

export async function hashAppLockPassword(
  password: string,
  saltBase64?: string,
): Promise<{ salt: string; hash: string }> {
  let salt: Uint8Array | null = saltBase64 ? fromBase64(saltBase64) : null;
  if (!salt || salt.length === 0) {
    salt = globalThis.crypto.getRandomValues(new Uint8Array(APP_LOCK.saltBytes));
  }
  const hash = await derive(password, salt);
  return { salt: toBase64(salt), hash: toBase64(hash) };
}

export async function verifyAppLockPassword(
  password: string,
  saltBase64: string,
  hashBase64: string,
): Promise<boolean> {
  const salt = fromBase64(saltBase64);
  const expected = fromBase64(hashBase64);
  if (!salt || salt.length === 0 || !expected || expected.length === 0) {
    return false;
  }
  const actual = await derive(password, salt);
  // Constant-time comparison: always walk the full length, fold differences into one accumulator.
  let diff = actual.length ^ expected.length;
  const length = Math.max(actual.length, expected.length);
  for (let index = 0; index < length; index += 1) {
    diff |= (actual[index] ?? 0) ^ (expected[index] ?? 0);
  }
  return diff === 0;
}
