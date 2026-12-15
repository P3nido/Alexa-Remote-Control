import fs from "node:fs/promises";
import { TypedEmitter } from "../util/index.js";
import { isNotFound, writeFileAtomic } from "./atomicFile.js";

export interface BoundedLogOptions<T> {
  max: number;
  filePath?: string;
  parse?: (raw: unknown) => T[];
}

/** In-memory ring of the latest `max` entries, optionally persisted as a JSON array. */
export class BoundedLog<T> {
  private readonly max: number;
  private readonly filePath: string | undefined;
  private readonly parse: ((raw: unknown) => T[]) | undefined;
  private entries: T[] = [];
  private readonly events = new TypedEmitter<{ change: T[] }>();
  private writeChain: Promise<void> = Promise.resolve();

  constructor(options: BoundedLogOptions<T>) {
    this.max = Math.max(1, Math.floor(options.max));
    this.filePath = options.filePath;
    this.parse = options.parse;
  }

  async load(): Promise<void> {
    if (!this.filePath) {
      return;
    }
    try {
      const raw = JSON.parse(await fs.readFile(this.filePath, "utf8")) as unknown;
      const parsed = this.parse ? this.parse(raw) : Array.isArray(raw) ? (raw as T[]) : [];
      this.entries = parsed.slice(-this.max);
    } catch (error) {
      if (!isNotFound(error)) {
        this.entries = [];
      }
    }
  }

  async append(entry: T): Promise<void> {
    this.entries.push(entry);
    if (this.entries.length > this.max) {
      this.entries.splice(0, this.entries.length - this.max);
    }
    await this.persist();
    this.events.emit("change", this.list());
  }

  list(): T[] {
    return [...this.entries];
  }

  async clear(): Promise<void> {
    this.entries = [];
    await this.persist();
    this.events.emit("change", []);
  }

  onChange(listener: (entries: T[]) => void): () => void {
    return this.events.on("change", listener);
  }

  private persist(): Promise<void> {
    const filePath = this.filePath;
    if (!filePath) {
      return Promise.resolve();
    }
    const snapshot = JSON.stringify(this.entries);
    const next = this.writeChain.then(() => writeFileAtomic(filePath, snapshot));
    this.writeChain = next.catch(() => undefined);
    return next;
  }
}
