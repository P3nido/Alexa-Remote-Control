import { z } from "zod";
import {
  AccountLinkingSchema,
  CLOUD_ROUTES,
  CloudBillingSchema,
  CloudDeviceSchema,
  CloudErrorBodySchema,
  CloudLicenseSchema,
  DEVICE_TOKEN_PENDING_ERRORS,
  DeviceAlexaIntegrationSchema,
  DevAckListResponseSchema,
  DevPublishCommandResponseSchema,
  DeviceListResponseSchema,
  DeviceStartResponseSchema,
  ProfileSchema,
  ProvisionFinalizeResponseSchema,
  ProvisionIntentResponseSchema,
  TokenResponseSchema,
  buildCloudPath,
  isRecord,
} from "@remoterelay/shared";
import type {
  AccountLinking,
  AlexaCommandAck,
  CloudBilling,
  CloudDevice,
  CloudLicense,
  DevPublishCommandRequest,
  DevPublishCommandResponse,
  DevSetPlanRequest,
  DeviceAlexaIntegration,
  DeviceStartResponse,
  DeviceTokenPendingError,
  DeviceUpsertRequest,
  PasswordLoginRequest,
  Profile,
  ProvisionFinalizeRequest,
  ProvisionFinalizeResponse,
  ProvisionIntentRequest,
  ProvisionIntentResponse,
  TokenResponse,
} from "@remoterelay/shared";

export class CloudApiError extends Error {
  readonly httpStatus: number | null;
  readonly errorCode: string;
  readonly body: unknown;

  constructor(input: { message: string; httpStatus: number | null; errorCode: string; body?: unknown }) {
    super(input.message);
    this.name = "CloudApiError";
    this.httpStatus = input.httpStatus;
    this.errorCode = input.errorCode;
    this.body = input.body ?? null;
  }
}

export interface CloudApiClientOptions {
  baseUrl: string;
  getAccessToken?: () => string | null | Promise<string | null>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

interface RequestSpec {
  method: HttpMethod;
  path: string;
  body?: unknown;
  query?: Readonly<Record<string, string | undefined>>;
  auth?: boolean;
}

const DEFAULT_TIMEOUT_MS = 15_000;

function isPendingError(value: unknown): value is DeviceTokenPendingError {
  return typeof value === "string" && (DEVICE_TOKEN_PENDING_ERRORS as readonly string[]).includes(value);
}

export class CloudApiClient {
  private readonly baseUrl: string;
  private readonly getAccessToken: () => string | null | Promise<string | null>;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: CloudApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.getAccessToken = options.getAccessToken ?? (() => null);
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /* ------------------------------ auth ------------------------------ */

  loginWithPassword(body: PasswordLoginRequest): Promise<TokenResponse> {
    return this.call(
      { method: "POST", path: CLOUD_ROUTES.authLogin, body, auth: false },
      TokenResponseSchema,
    );
  }

  refresh(refreshToken: string): Promise<TokenResponse> {
    return this.call(
      { method: "POST", path: CLOUD_ROUTES.authRefresh, body: { refreshToken }, auth: false },
      TokenResponseSchema,
    );
  }

  startDeviceLogin(clientName: string): Promise<DeviceStartResponse> {
    return this.call(
      { method: "POST", path: CLOUD_ROUTES.authDeviceStart, body: { clientName }, auth: false },
      DeviceStartResponseSchema,
    );
  }

  async pollDeviceToken(
    deviceCode: string,
  ): Promise<{ status: "ok"; tokens: TokenResponse } | { status: "pending"; reason: DeviceTokenPendingError }> {
    try {
      const tokens = await this.call(
        { method: "POST", path: CLOUD_ROUTES.authDeviceToken, body: { deviceCode }, auth: false },
        TokenResponseSchema,
      );
      return { status: "ok", tokens };
    } catch (error) {
      if (error instanceof CloudApiError && error.httpStatus === 400 && isPendingError(error.errorCode)) {
        return { status: "pending", reason: error.errorCode };
      }
      throw error;
    }
  }

  /** Mock-only route that stands in for the hosted approval UI. Needs the bearer of a signed-in user. */
  async approveDeviceCode(userCode: string): Promise<void> {
    await this.call({ method: "POST", path: CLOUD_ROUTES.authDeviceApprove, body: { userCode } }, null);
  }

  /* ------------------------------- me ------------------------------- */

  getProfile(): Promise<Profile> {
    return this.call({ method: "GET", path: CLOUD_ROUTES.meProfile }, ProfileSchema);
  }

  acceptLegal(version: string): Promise<Profile> {
    return this.call(
      { method: "POST", path: CLOUD_ROUTES.meProfileLegalAcceptance, body: { version } },
      ProfileSchema,
    );
  }

  getLicense(): Promise<CloudLicense> {
    return this.call({ method: "GET", path: CLOUD_ROUTES.meLicense }, CloudLicenseSchema);
  }

  startProTrial(): Promise<CloudLicense> {
    return this.call({ method: "POST", path: CLOUD_ROUTES.meTrialStart, body: {} }, CloudLicenseSchema);
  }

  getBilling(): Promise<CloudBilling> {
    return this.call({ method: "GET", path: CLOUD_ROUTES.meBilling }, CloudBillingSchema);
  }

  /* ----------------------------- devices ---------------------------- */

  async listDevices(): Promise<CloudDevice[]> {
    const response = await this.call({ method: "GET", path: CLOUD_ROUTES.devices }, DeviceListResponseSchema);
    return response.devices;
  }

  /** Creates the device (POST) when `body.id` is missing, otherwise upserts it (PUT). */
  upsertDevice(body: DeviceUpsertRequest): Promise<CloudDevice> {
    if (body.id) {
      return this.call(
        { method: "PUT", path: buildCloudPath(CLOUD_ROUTES.device, { deviceId: body.id }), body },
        CloudDeviceSchema,
      );
    }
    return this.call({ method: "POST", path: CLOUD_ROUTES.devices, body }, CloudDeviceSchema);
  }

  async deleteDevice(id: string): Promise<void> {
    await this.call({ method: "DELETE", path: buildCloudPath(CLOUD_ROUTES.device, { deviceId: id }) }, null);
  }

  /* ------------------------------ alexa ----------------------------- */

  getAccountLinking(): Promise<AccountLinking> {
    return this.call({ method: "GET", path: CLOUD_ROUTES.alexaAccountLinking }, AccountLinkingSchema);
  }

  getDeviceAlexaIntegration(deviceId: string): Promise<DeviceAlexaIntegration> {
    return this.call(
      { method: "GET", path: buildCloudPath(CLOUD_ROUTES.deviceAlexaIntegration, { deviceId }) },
      DeviceAlexaIntegrationSchema,
    );
  }

  createProvisionIntent(deviceId: string, body: ProvisionIntentRequest): Promise<ProvisionIntentResponse> {
    return this.call(
      { method: "POST", path: buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionIntents, { deviceId }), body },
      ProvisionIntentResponseSchema,
    );
  }

  finalizeProvisionIntent(
    deviceId: string,
    intentId: string,
    body: ProvisionFinalizeRequest,
  ): Promise<ProvisionFinalizeResponse> {
    return this.call(
      {
        method: "POST",
        path: buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionFinalize, { deviceId, intentId }),
        body,
      },
      ProvisionFinalizeResponseSchema,
    );
  }

  /* ------------------------------- dev ------------------------------ */

  devPublishCommand(deviceId: string, body: DevPublishCommandRequest): Promise<DevPublishCommandResponse> {
    return this.call(
      { method: "POST", path: buildCloudPath(CLOUD_ROUTES.devPublishCommand, { deviceId }), body },
      DevPublishCommandResponseSchema,
    );
  }

  async devListAcks(deviceId: string, commandId?: string): Promise<AlexaCommandAck[]> {
    const response = await this.call(
      {
        method: "GET",
        path: buildCloudPath(CLOUD_ROUTES.devListAcks, { deviceId }),
        query: { commandId },
      },
      DevAckListResponseSchema,
    );
    return response.acks;
  }

  devSetPlan(email: string, body: DevSetPlanRequest): Promise<CloudLicense> {
    return this.call(
      { method: "PUT", path: buildCloudPath(CLOUD_ROUTES.devSetPlan, { email }), body },
      CloudLicenseSchema,
    );
  }

  /* ----------------------------- plumbing --------------------------- */

  private async call<S extends z.ZodTypeAny>(spec: RequestSpec, schema: S): Promise<z.output<S>>;
  private async call(spec: RequestSpec, schema: null): Promise<null>;
  private async call(spec: RequestSpec, schema: z.ZodTypeAny | null): Promise<unknown> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (spec.auth !== false) {
      const token = await this.getAccessToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }
    let body: string | undefined;
    if (spec.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(spec.body);
    }

    let url = `${this.baseUrl}${spec.path}`;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(spec.query ?? {})) {
      if (value !== undefined) {
        params.set(key, value);
      }
    }
    const queryString = params.toString();
    if (queryString) {
      url += `?${queryString}`;
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: spec.method,
        headers,
        ...(body !== undefined ? { body } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const name = isRecord(error) ? error.name : undefined;
      if (name === "TimeoutError" || name === "AbortError") {
        throw new CloudApiError({
          message: `Request timed out after ${this.timeoutMs} ms`,
          httpStatus: null,
          errorCode: "TIMEOUT",
        });
      }
      throw new CloudApiError({
        message: error instanceof Error ? error.message : "Network request failed",
        httpStatus: null,
        errorCode: "NETWORK_ERROR",
      });
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      const name = isRecord(error) ? error.name : undefined;
      throw new CloudApiError({
        message: error instanceof Error ? error.message : "Failed to read response",
        httpStatus: response.status,
        errorCode: name === "TimeoutError" ? "TIMEOUT" : "NETWORK_ERROR",
      });
    }
    let parsed: unknown = null;
    let parseFailed = false;
    if (text.trim().length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parseFailed = true;
      }
    }

    if (!response.ok) {
      const errorBody = CloudErrorBodySchema.safeParse(parsed);
      const fields = errorBody.success ? errorBody.data : {};
      throw new CloudApiError({
        message: fields.message || fields.error || `HTTP ${response.status}`,
        httpStatus: response.status,
        errorCode: fields.error || `HTTP_${response.status}`,
        body: parsed ?? text,
      });
    }

    if (schema === null) {
      return null;
    }
    const result = parseFailed ? null : schema.safeParse(parsed);
    if (!result || !result.success) {
      throw new CloudApiError({
        message: "Cloud API response did not match the expected schema",
        httpStatus: response.status,
        errorCode: "INVALID_RESPONSE",
        body: parsed,
      });
    }
    return result.data;
  }
}
