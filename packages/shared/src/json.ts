import { z } from "zod";

/** JSON value model used for every free-form payload/meta field crossing a boundary. */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(JsonValueSchema),
  ]),
);

export const JsonObjectSchema: z.ZodType<JsonObject> = z.record(JsonValueSchema);

/** ISO-8601 timestamp string (validated loosely: must be Date.parse-able). */
export const IsoDateSchema = z
  .string()
  .refine((value) => Number.isFinite(Date.parse(value)), { message: "Invalid ISO date" });
