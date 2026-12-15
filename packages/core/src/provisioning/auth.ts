import type { AuthTokens, DeviceStartResponse, TokenResponse } from "@remoterelay/shared";
import { delay } from "../util/index.js";
import { CloudApiError } from "./cloud-api-client.js";
import type { CloudApiClient } from "./cloud-api-client.js";

export interface WaitForDeviceLoginOptions {
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
}

const SLOW_DOWN_STEP_SECONDS = 5;

/** Polls the device-code token route, honouring `interval`, `slow_down`, expiry and abort. */
export async function waitForDeviceLogin(
  api: CloudApiClient,
  start: DeviceStartResponse,
  options: WaitForDeviceLoginOptions = {},
): Promise<TokenResponse> {
  const sleep = options.sleep ?? delay;
  const signal = options.signal;
  let intervalSeconds = start.interval;
  let elapsedSeconds = 0;

  const abort = (): CloudApiError =>
    new CloudApiError({ message: "Device login aborted", httpStatus: null, errorCode: "ABORTED" });

  while (elapsedSeconds <= start.expiresIn) {
    if (signal?.aborted) {
      throw abort();
    }
    const result = await api.pollDeviceToken(start.deviceCode);
    if (result.status === "ok") {
      return result.tokens;
    }
    if (result.reason === "expired_token" || result.reason === "access_denied") {
      throw new CloudApiError({
        message: result.reason === "expired_token" ? "Device code expired" : "Device login was denied",
        httpStatus: 400,
        errorCode: result.reason,
      });
    }
    if (result.reason === "slow_down") {
      intervalSeconds += SLOW_DOWN_STEP_SECONDS;
    }
    if (signal?.aborted) {
      throw abort();
    }
    await sleep(intervalSeconds * 1000);
    elapsedSeconds += intervalSeconds;
  }
  throw new CloudApiError({ message: "Device code expired", httpStatus: null, errorCode: "expired_token" });
}

export function tokensFromResponse(response: TokenResponse, now: Date = new Date()): AuthTokens {
  return {
    accessToken: response.accessToken,
    refreshToken: response.refreshToken,
    idToken: response.idToken,
    tokenType: response.tokenType,
    scope: response.scope,
    expiresAt: new Date(now.getTime() + response.expiresIn * 1000).toISOString(),
  };
}

/** True when the access token is expired or expires within `skewMs` (default 60 s). Unparsable dates count as expiring. */
export function isTokenExpiring(tokens: AuthTokens, nowMs: number = Date.now(), skewMs = 60_000): boolean {
  const expiresAt = Date.parse(tokens.expiresAt);
  if (Number.isNaN(expiresAt)) {
    return true;
  }
  return expiresAt - skewMs <= nowMs;
}
