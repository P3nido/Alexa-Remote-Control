import fs from "node:fs/promises";
import { isNotFound, writeFileAtomic } from "./atomicFile.js";

export interface JsonFileStoreOptions<T> {
  filePath: string;
  parse: (raw: unknown) => T;
  fallback: () => T;
}

/** Small JSON document store: atomic saves, corrupt files are quarantined. */
export class JsonFileStore<T> {
  private readonly filePath: string;
  private readonly parse: (raw: unknown) => T;
  private readonly fallback: () => T;

  constructor(options: JsonFileStoreOptions<T>) {
    this.filePath = options.filePath;
    this.parse = options.parse;
    this.fallback = options.fallback;
  }

  async load(): Promise<T> {
    let text: string;
    try {
      text = await fs.readFile(this.filePath, "utf8");
    } catch (error) {
      if (isNotFound(error)) {
        return this.fallback();
      }
      throw error;
    }
    try {
      return this.parse(JSON.parse(text) as unknown);
    } catch {
      await this.quarantine();
      return this.fallback();
    }
  }

  async save(value: T): Promise<void> {
    await writeFileAtomic(this.filePath, `${JSON.stringify(value, null, 2)}\n`);
  }

  private async quarantine(): Promise<void> {
    const target = `${this.filePath}.corrupt-${Date.now()}`;
    try {
      await fs.rename(this.filePath, target);
    } catch {
      // best effort: a file we cannot move is simply ignored
    }
  }
}
