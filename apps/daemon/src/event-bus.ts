import { BoundedLog, TypedEmitter, createId } from "@remoterelay/core";
import { CONFIG_LIMITS, DaemonEventSchema, type Clock, type DaemonEvent, type JsonObject, type LogLevel } from "@remoterelay/shared";

export interface EventBusOptions {
  clock: Clock;
  /** persisted history file (omit for memory only) */
  filePath?: string;
}

export interface EmitInput {
  level: LogLevel;
  type: string;
  message: string;
  meta?: JsonObject;
}

type Sink = (event: DaemonEvent) => void | Promise<void>;

/**
 * Local event hub: keeps a bounded history, fans events out to listeners and to
 * registered sinks (IPC broadcast, telemetry). Sink promises are tracked so stop() can drain them.
 */
export class EventBus {
  private readonly clock: Clock;
  private readonly history: BoundedLog<DaemonEvent>;
  private readonly emitter = new TypedEmitter<{ event: DaemonEvent }>();
  private readonly sinks = new Set<Sink>();
  private readonly pending = new Set<Promise<unknown>>();

  constructor(options: EventBusOptions) {
    this.clock = options.clock;
    this.history = new BoundedLog<DaemonEvent>({
      max: CONFIG_LIMITS.maxEventHistory,
      ...(options.filePath === undefined ? {} : { filePath: options.filePath }),
      parse: (raw) => {
        if (!Array.isArray(raw)) {
          return [];
        }
        const events: DaemonEvent[] = [];
        for (const item of raw) {
          const parsed = DaemonEventSchema.safeParse(item);
          if (parsed.success) {
            events.push(parsed.data);
          }
        }
        return events;
      },
    });
  }

  load(): Promise<void> {
    return this.history.load();
  }

  recent(): DaemonEvent[] {
    return this.history.list();
  }

  onEvent(listener: (event: DaemonEvent) => void): () => void {
    return this.emitter.on("event", listener);
  }

  addSink(sink: Sink): () => void {
    this.sinks.add(sink);
    return () => {
      this.sinks.delete(sink);
    };
  }

  emit(input: EmitInput): DaemonEvent {
    const event: DaemonEvent = {
      id: createId("evt"),
      timestamp: this.clock.now().toISOString(),
      level: input.level,
      type: input.type,
      message: input.message,
      meta: input.meta ?? {},
    };
    this.track(this.history.append(event));
    this.emitter.emit("event", event);
    for (const sink of this.sinks) {
      try {
        const result = sink(event);
        if (result instanceof Promise) {
          this.track(result);
        }
      } catch {
        // sinks must never break event delivery
      }
    }
    return event;
  }

  /** Registers a background promise (errors swallowed) so drain() can await it. */
  track(promise: Promise<unknown>): void {
    const guarded = promise.then(
      () => undefined,
      () => undefined,
    );
    this.pending.add(guarded);
    void guarded.then(() => {
      this.pending.delete(guarded);
    });
  }

  async drain(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending]);
    }
  }
}
