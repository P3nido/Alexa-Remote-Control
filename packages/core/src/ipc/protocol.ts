import {
  DEFAULTS,
  ENV_VARS,
  IPC_VERSION,
  IpcMessageSchema,
  isRecord,
  type EnvBag,
  type IpcAgentRole,
  type IpcErrorCode,
  type IpcMessage,
  type IpcMessageOf,
  type ServiceCommandRequest,
  type ServiceCommandResult,
} from "@remoterelay/shared";

export interface IpcConnectionInfo {
  transportId: string;
  agentId: string | null;
  role: IpcAgentRole | null;
}

/** Per-platform endpoint; REMOTERELAY_SERVICE_IPC_ENDPOINT wins. */
export function resolveServiceIpcEndpoint(platform: string, env: EnvBag = {}): string {
  const override = env[ENV_VARS.SERVICE_IPC_ENDPOINT]?.trim();
  if (override) {
    return override;
  }
  if (platform === "win32") {
    return DEFAULTS.serviceIpcEndpointWindows;
  }
  return platform === "darwin" ? DEFAULTS.serviceIpcEndpointDarwin : DEFAULTS.serviceIpcEndpointLinux;
}

export function encodeIpcMessage(message: IpcMessage): string {
  return `${JSON.stringify(message)}\n`;
}

export function buildIpcError(code: IpcErrorCode, message: string, requestId?: string): IpcMessageOf<"error"> {
  return {
    ipcVersion: IPC_VERSION,
    type: "error",
    ...(requestId === undefined ? {} : { requestId }),
    payload: { errorCode: code, message },
  };
}

export function parseIpcLine(
  line: string,
): { ok: true; message: IpcMessage } | { ok: false; error: IpcMessageOf<"error"> } {
  let raw: unknown;
  try {
    raw = JSON.parse(line) as unknown;
  } catch {
    return { ok: false, error: buildIpcError("invalid_json", "Line is not valid JSON") };
  }
  if (!isRecord(raw)) {
    return { ok: false, error: buildIpcError("invalid_message", "Message must be a JSON object") };
  }
  const requestId = typeof raw["requestId"] === "string" && raw["requestId"] ? raw["requestId"] : undefined;
  if (raw["ipcVersion"] !== IPC_VERSION) {
    return {
      ok: false,
      error: buildIpcError("unsupported_version", `Only ipcVersion ${IPC_VERSION} is supported`, requestId),
    };
  }
  const parsed = IpcMessageSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: buildIpcError("invalid_message", parsed.error.issues[0]?.message ?? "Invalid message", requestId),
    };
  }
  return { ok: true, message: parsed.data };
}

/** Failure result for a request that never reached a handler (timeouts, no peer, ...). */
export function failedCommandResult(
  request: ServiceCommandRequest,
  route: ServiceCommandResult["route"],
  errorCode: string,
  errorMessage: string,
): ServiceCommandResult {
  return {
    commandId: request.commandId,
    commandName: request.commandName,
    ok: false,
    route,
    status: "FAILED",
    errorCode,
    errorMessage,
    execution: null,
    data: null,
    snapshot: null,
    rtcSession: null,
    powerState: null,
  };
}
