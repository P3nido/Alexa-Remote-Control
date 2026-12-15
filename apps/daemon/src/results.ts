import {
  JsonObjectSchema,
  type AckStatus,
  type JsonObject,
  type ServiceCommandRequest,
  type ServiceCommandResult,
} from "@remoterelay/shared";

type Route = ServiceCommandResult["route"];

/** Builds a complete ServiceCommandResult; unspecified fields are null. */
export function commandResult(
  request: ServiceCommandRequest,
  route: Route,
  fields: Partial<Omit<ServiceCommandResult, "commandId" | "commandName" | "route">> = {},
): ServiceCommandResult {
  return {
    commandId: request.commandId,
    commandName: request.commandName,
    ok: fields.status === undefined ? true : fields.status === "SUCCEEDED",
    route,
    status: "SUCCEEDED",
    errorCode: null,
    errorMessage: null,
    execution: null,
    data: null,
    snapshot: null,
    rtcSession: null,
    powerState: null,
    ...fields,
  };
}

export function okResult(
  request: ServiceCommandRequest,
  route: Route,
  data: JsonObject | null = null,
): ServiceCommandResult {
  return commandResult(request, route, { status: "SUCCEEDED", ok: true, data });
}

export function failResult(
  request: ServiceCommandRequest,
  route: Route,
  status: Exclude<AckStatus, "SUCCEEDED">,
  errorCode: string,
  message: string,
): ServiceCommandResult {
  return commandResult(request, route, { status, ok: false, errorCode, errorMessage: message.slice(0, 256) });
}

/** Converts any JSON-serializable value into a validated JsonObject (drops undefined). */
export function toJsonObject(value: unknown): JsonObject {
  return JsonObjectSchema.parse(JSON.parse(JSON.stringify(value)) as unknown);
}
