import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/** Atomic write: temp file in the same directory, then rename. Creates parent dirs. */
export async function writeFileAtomic(filePath: string, data: string | Uint8Array, mode?: number): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, data, mode === undefined ? undefined : { mode });
    await fs.rename(tmp, filePath);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}
