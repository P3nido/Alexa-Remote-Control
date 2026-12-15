/**
 * Small isomorphic helpers shared by every core module. OWNED BY THE ARCHITECT.
 * (No node:* imports here: core/policy re-uses it in the renderer bundle.)
 */
import type { Clock, JsonObject, LogLevel, LogSink, Logger } from "@remoterelay/shared";

export const systemClock: Clock = {
  now: () => new Date(),
};

/** Fixed/manual clock for tests. */
export function createManualClock(start: Date | string = "2026-01-01T00:00:00.000Z"): Clock & {
  set(value: Date | string): void;
  advance(ms: number): void;
} {
  let current = new Date(start).getTime();
  return {
    now: () => new Date(current),
    set: (value) => {
      current = new Date(value).getTime();
    },
    advance: (ms) => {
      current += ms;
    },
  };
}

/** Random id: `${prefix}-${uuid}` using WebCrypto (available in Node 22 and browsers). */
export function createId(prefix: string): string {
  return `${prefix}-${globalThis.crypto.randomUUID()}`;
}

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function parseLogLevel(value: string | undefined, fallback: LogLevel = "info"): LogLevel {
  const candidate = (value ?? "").trim().toLowerCase();
  return candidate === "debug" || candidate === "info" || candidate === "warn" || candidate === "error"
    ? candidate
    : fallback;
}

/** Logger writing through a sink (default: console). Messages below minLevel are dropped. */
export function createLogger(options: { scope: string; minLevel?: LogLevel; sink?: LogSink }): Logger {
  const minLevel = options.minLevel ?? "info";
  const sink: LogSink =
    options.sink ??
    ((level, message, meta) => {
      const line = `[${new Date().toISOString()}] ${level.toUpperCase()} ${message}`;
      const hasMeta = Object.keys(meta).length > 0;
      if (level === "error") {
        console.error(line, hasMeta ? meta : "");
      } else if (level === "warn") {
        console.warn(line, hasMeta ? meta : "");
      } else {
        console.log(line, hasMeta ? meta : "");
      }
    });
  const emit = (level: LogLevel, message: string, meta?: JsonObject): void => {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[minLevel]) {
      return;
    }
    sink(level, `[${options.scope}] ${message}`, meta ?? {});
  };
  return {
    debug: (message, meta) => emit("debug", message, meta),
    info: (message, meta) => emit("info", message, meta),
    warn: (message, meta) => emit("warn", message, meta),
    error: (message, meta) => emit("error", message, meta),
  };
}

export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** Minimal strongly-typed event emitter (isomorphic, no node:events). */
export class TypedEmitter<Events extends { [K in keyof Events]: unknown }> {
  private readonly listeners = new Map<keyof Events, Set<(payload: never) => void>>();

  on<K extends keyof Events>(event: K, listener: (payload: Events[K]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as (payload: never) => void);
    return () => {
      set?.delete(listener as (payload: never) => void);
    };
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.listeners.get(event);
    if (!set) {
      return;
    }
    for (const listener of [...set]) {
      try {
        (listener as (value: Events[K]) => void)(payload);
      } catch {
        // listener errors must never break the emitter
      }
    }
  }

  removeAll(): void {
    this.listeners.clear();
  }
}

/** Converts an unknown thrown value into a readable message. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === "string" ? error : JSON.stringify(error);
}

/** Resolves after ms. */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
