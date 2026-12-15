import {
  ACK_STATUSES,
  AlexaCommandAckSchema,
  COMMAND_LIMITS,
  sanitizeNullableText,
  sanitizeText,
  type AckStatus,
  type AlexaCommand,
  type AlexaCommandAck,
  type ExecutionResult,
  type PowerStateInfo,
  type RtcSessionResult,
  type ServiceCommandResult,
  type SnapshotResult,
} from "@remoterelay/shared";

export interface BuildAckInput {
  command?: {
    commandId: string | null;
    action: string | null;
    correlationToken: string | null;
    requestId: string | null;
  } | null;
  credentials?: { deviceId: string; thingName: string } | null;
  topic?: string | null;
  receivedAt?: string | Date | null;
  completedAt?: string | Date | null;
  status: string;
  execution?: ExecutionResult | null;
  snapshot?: SnapshotResult | null;
  rtcSession?: RtcSessionResult | null;
  powerState?: PowerStateInfo | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}

function normalizeStatus(status: string): AckStatus {
  const upper = status.trim().toUpperCase();
  return (ACK_STATUSES as readonly string[]).includes(upper) ? (upper as AckStatus) : "FAILED";
}

function toIso(value: string | Date | null | undefined, fallback: string): string {
  if (value === null || value === undefined) {
    return fallback;
  }
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : fallback;
}

function stripWhitespace(value: string): string {
  return value.replace(/\s+/g, "");
}

function buildSnapshot(snapshot: SnapshotResult | null | undefined): SnapshotResult | null {
  if (!snapshot) {
    return null;
  }
  return {
    ...snapshot,
    imageBase64: stripWhitespace(snapshot.imageBase64).slice(0, COMMAND_LIMITS.maxSnapshotBase64Length),
  };
}

/** Builds a command ack; the output always satisfies AlexaCommandAckSchema. */
export function buildAlexaCommandAck(input: BuildAckInput): AlexaCommandAck {
  const nowIso = new Date().toISOString();
  const receivedAt = toIso(input.receivedAt, nowIso);
  const completedAt = toIso(input.completedAt, nowIso);
  const execution = input.execution ?? null;
  const exitCode =
    execution !== null && typeof execution.exitCode === "number" && Number.isInteger(execution.exitCode)
      ? execution.exitCode
      : null;
  const ack: AlexaCommandAck = {
    schemaVersion: 1,
    kind: "command_ack",
    commandId: input.command?.commandId ?? null,
    action: input.command?.action ?? null,
    deviceId: input.credentials?.deviceId ?? null,
    thingName: input.credentials?.thingName ?? null,
    topic: input.topic ?? null,
    receivedAt,
    completedAt,
    status: normalizeStatus(input.status),
    correlationToken: input.command?.correlationToken ?? null,
    requestId: input.command?.requestId ?? null,
    errorCode: sanitizeNullableText(input.errorCode, COMMAND_LIMITS.maxAckErrorCodeLength),
    errorMessage: sanitizeNullableText(input.errorMessage, COMMAND_LIMITS.maxAckErrorMessageLength),
    result: {
      executionStatus: execution?.status ?? "UNKNOWN",
      exitCode,
      stdout: sanitizeText(execution?.stdout ?? "", COMMAND_LIMITS.maxAckStdLength),
      stderr: sanitizeText(execution?.stderr ?? "", COMMAND_LIMITS.maxAckStdLength),
    },
    snapshot: buildSnapshot(input.snapshot),
    rtcSession: input.rtcSession ?? null,
    powerState: input.powerState ?? null,
  };
  return AlexaCommandAckSchema.parse(ack);
}

/** Converts an internal ServiceCommandResult into the ack published to the cloud. */
export function buildAckFromServiceResult(input: {
  command: AlexaCommand;
  result: ServiceCommandResult;
  credentials: { deviceId: string; thingName: string } | null;
  topic: string | null;
  receivedAt: string;
  completedAt?: string;
}): AlexaCommandAck {
  const { command, result } = input;
  return buildAlexaCommandAck({
    command: {
      commandId: command.commandId,
      action: command.action,
      correlationToken: command.correlationToken,
      requestId: command.requestId,
    },
    credentials: input.credentials,
    topic: input.topic,
    receivedAt: input.receivedAt,
    completedAt: input.completedAt ?? null,
    status: result.status,
    execution: result.execution,
    snapshot: result.snapshot,
    rtcSession: result.rtcSession,
    powerState: result.powerState,
    errorCode: result.errorCode,
    errorMessage: result.errorMessage,
  });
}
