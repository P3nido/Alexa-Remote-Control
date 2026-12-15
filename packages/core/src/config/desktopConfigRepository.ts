import type { DesktopConfig } from "@remoterelay/shared";
import { TypedEmitter } from "../util/index.js";
import { JsonFileStore } from "./jsonFileStore.js";

export interface DesktopConfigRepositoryOptions {
  filePath: string;
  normalize: (raw: unknown) => DesktopConfig;
  createDefault: () => DesktopConfig;
}

/** Persists the desktop config. Writes are serialized so concurrent updates never lose data. */
export class DesktopConfigRepository {
  private readonly store: JsonFileStore<DesktopConfig>;
  private readonly normalize: (raw: unknown) => DesktopConfig;
  private readonly events = new TypedEmitter<{ change: DesktopConfig }>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: DesktopConfigRepositoryOptions) {
    this.normalize = options.normalize;
    this.store = new JsonFileStore<DesktopConfig>({
      filePath: options.filePath,
      parse: options.normalize,
      fallback: options.createDefault,
    });
  }

  load(): Promise<DesktopConfig> {
    return this.enqueue(() => this.store.load());
  }

  save(config: DesktopConfig): Promise<DesktopConfig> {
    return this.enqueue(() => this.persist(config));
  }

  update(mutator: (current: DesktopConfig) => DesktopConfig | Promise<DesktopConfig>): Promise<DesktopConfig> {
    return this.enqueue(async () => {
      const current = await this.store.load();
      const next = await mutator(current);
      return this.persist(next);
    });
  }

  onChange(listener: (config: DesktopConfig) => void): () => void {
    return this.events.on("change", listener);
  }

  private async persist(config: DesktopConfig): Promise<DesktopConfig> {
    const normalized = this.normalize(config);
    const stamped: DesktopConfig = { ...normalized, updatedAt: new Date().toISOString() };
    await this.store.save(stamped);
    this.events.emit("change", stamped);
    return stamped;
  }

  private enqueue<R>(task: () => Promise<R>): Promise<R> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
