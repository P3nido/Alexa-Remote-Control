import {
  CLOUD_ROUTES,
  DeviceApproveRequestSchema,
  DeviceStartRequestSchema,
  DeviceTokenRequestSchema,
  PasswordLoginRequestSchema,
  RefreshRequestSchema,
} from "@remoterelay/shared";
import type { CloudApp } from "../../app.js";
import { MockCloudError } from "../../errors.js";
import type { UserRecord } from "../../store.js";
import { jsonResult, type Router } from "../router.js";

export function registerAuthRoutes(router: Router<UserRecord>, app: CloudApp): void {
  const { store } = app;

  router.open("POST", CLOUD_ROUTES.authLogin, async (ctx) => {
    const body = await ctx.parseBody(PasswordLoginRequestSchema);
    const user = store.checkPassword(body.email, body.password);
    if (!user) {
      throw new MockCloudError(401, "invalid_credentials", "Invalid email or password");
    }
    return jsonResult(200, store.issueTokens(user));
  });

  router.open("POST", CLOUD_ROUTES.authRefresh, async (ctx) => {
    const body = await ctx.parseBody(RefreshRequestSchema);
    const tokens = store.refresh(body.refreshToken);
    if (!tokens) {
      throw new MockCloudError(401, "invalid_refresh_token", "Refresh token is invalid or expired");
    }
    return jsonResult(200, tokens);
  });

  router.open("POST", CLOUD_ROUTES.authDeviceStart, async (ctx) => {
    const body = await ctx.parseBody(DeviceStartRequestSchema);
    const started = store.startDeviceCode(body.clientName);
    const verificationUri = `${app.httpUrl}/device`;
    return jsonResult(200, {
      deviceCode: started.deviceCode,
      userCode: started.userCode,
      verificationUri,
      verificationUriComplete: `${verificationUri}?user_code=${encodeURIComponent(started.userCode)}`,
      expiresIn: started.expiresIn,
      interval: 1,
    });
  });

  router.open("POST", CLOUD_ROUTES.authDeviceToken, async (ctx) => {
    const body = await ctx.parseBody(DeviceTokenRequestSchema);
    const polled = store.pollDeviceCode(body.deviceCode);
    if (polled.status === "ok") {
      return jsonResult(200, polled.tokens);
    }
    if (polled.status === "pending") {
      return jsonResult(400, { error: polled.reason, message: `Device login: ${polled.reason}` });
    }
    return jsonResult(400, { error: "invalid_grant", message: "Unknown device code" });
  });

  router.secure("POST", CLOUD_ROUTES.authDeviceApprove, async (ctx) => {
    const body = await ctx.parseBody(DeviceApproveRequestSchema);
    const outcome = store.approveDeviceCode(body.userCode, ctx.user);
    if (outcome === "not_found") {
      throw new MockCloudError(404, "invalid_user_code", "Unknown user code");
    }
    if (outcome === "expired") {
      throw new MockCloudError(400, "expired_token", "User code expired");
    }
    return jsonResult(200, { approved: true });
  });
}
