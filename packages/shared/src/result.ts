import { z } from "zod";

/**
 * Uniform result type for every mutating desktop IPC call and most service operations.
 * Never throw across a process boundary: return `fail(...)` instead.
 */
export type ActionSuccess<T> = { ok: true; data: T };
export type ActionFailure = { ok: false; errorCode: string; errorMessage: string };
export type ActionResult<T = null> = ActionSuccess<T> | ActionFailure;

export function ok<T>(data: T): ActionSuccess<T> {
  return { ok: true, data };
}

export function okEmpty(): ActionSuccess<null> {
  return { ok: true, data: null };
}

export function fail(errorCode: string, errorMessage: string): ActionFailure {
  return { ok: false, errorCode, errorMessage };
}

export const ActionFailureSchema = z.object({
  ok: z.literal(false),
  errorCode: z.string(),
  errorMessage: z.string(),
});

/** Builds a zod schema for ActionResult<T> given the schema of T. */
export function actionResultSchema<T extends z.ZodTypeAny>(data: T) {
  return z.discriminatedUnion("ok", [z.object({ ok: z.literal(true), data }), ActionFailureSchema]);
}

/** Common error codes used across desktop IPC / service IPC / cloud client. */
export const COMMON_ERROR_CODES = [
  "INVALID_ARGUMENT",
  "NOT_AUTHENTICATED",
  "PLAN_REQUIRED",
  "NOT_FOUND",
  "NETWORK_ERROR",
  "HTTP_ERROR",
  "TIMEOUT",
  "SERVICE_UNAVAILABLE",
  "NO_USER_SESSION",
  "NOT_IMPLEMENTED",
  "UNSUPPORTED_PLATFORM",
  "CANCELLED",
  "INTERNAL_ERROR",
] as const;
export type CommonErrorCode = (typeof COMMON_ERROR_CODES)[number];
