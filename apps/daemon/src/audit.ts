import { BoundedLog, createId } from "@remoterelay/core";
import {
  AUDIT_ACTORS,
  AUDIT_OUTCOMES,
  AuditEntrySchema,
  CONFIG_LIMITS,
  type AckStatus,
  type AuditEntry,
  type Clock,
  type CommandOrigin,
} from "@remoterelay/shared";

type AuditActor = (typeof AUDIT_ACTORS)[number];
type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export function actorForOrigin(origin: CommandOrigin): AuditActor {
  switch (origin) {
    case "alexa_mqtt":
      return "alexa";
    case "home_assistant":
      return "home_assistant";
    case "homekit":
      return "homekit";
    case "matter":
      return "matter";
    case "desktop_ui":
    case "service_ipc":
      return "desktop";
    case "test":
      return "system";
  }
}

export function outcomeForStatus(status: AckStatus): AuditOutcome {
  switch (status) {
    case "SUCCEEDED":
      return "succeeded";
    case "REJECTED":
      return "rejected";
    case "UNSUPPORTED":
      return "unsupported";
    case "FAILED":
    case "INVALID":
      return "failed";
  }
}

/** Bounded, persisted audit trail of every command the service handled. */
export class AuditTrail {
  private readonly clock: Clock;
  private readonly log: BoundedLog<AuditEntry>;

  constructor(options: { clock: Clock; filePath?: string }) {
    this.clock = options.clock;
    this.log = new BoundedLog<AuditEntry>({
      max: CONFIG_LIMITS.maxAuditEntries,
      ...(options.filePath === undefined ? {} : { filePath: options.filePath }),
      parse: (raw) => {
        if (!Array.isArray(raw)) {
          return [];
        }
        const entries: AuditEntry[] = [];
        for (const item of raw) {
          const parsed = AuditEntrySchema.safeParse(item);
          if (parsed.success) {
            entries.push(parsed.data);
          }
        }
        return entries;
      },
    });
  }

  load(): Promise<void> {
    return this.log.load();
  }

  list(): AuditEntry[] {
    return this.log.list();
  }

  record(input: {
    actor: AuditActor;
    action: string;
    commandId: string | null;
    outcome: AuditOutcome;
    detail: string;
  }): Promise<void> {
    return this.log.append({
      id: createId("audit"),
      timestamp: this.clock.now().toISOString(),
      actor: input.actor,
      action: input.action.slice(0, 120),
      commandId: input.commandId,
      outcome: input.outcome,
      detail: input.detail.slice(0, 300),
    });
  }
}
