import { CLOUD_ROUTES, DevPublishCommandRequestSchema, DevSetPlanRequestSchema } from "@remoterelay/shared";
import type { CloudApp } from "../../app.js";
import { MockCloudError } from "../../errors.js";
import type { UserRecord } from "../../store.js";
import { jsonResult, type Router } from "../router.js";

/** Mock-only helpers: they stand in for the Alexa Lambda and an admin console. */
export function registerDevRoutes(router: Router<UserRecord>, app: CloudApp): void {
  const { store } = app;

  const ownedDeviceId = (user: UserRecord, deviceId: string): string => {
    store.getDevice(user, deviceId); // throws 404 for unknown / foreign devices
    return deviceId;
  };

  router.secure("POST", CLOUD_ROUTES.devPublishCommand, async (ctx) => {
    const deviceId = ownedDeviceId(ctx.user, ctx.params["deviceId"] ?? "");
    const body = await ctx.parseBody(DevPublishCommandRequestSchema);
    return jsonResult(200, await app.publishCommand(deviceId, body));
  });

  router.secure("GET", CLOUD_ROUTES.devListAcks, (ctx) => {
    const deviceId = ownedDeviceId(ctx.user, ctx.params["deviceId"] ?? "");
    const commandId = ctx.query.get("commandId") ?? undefined;
    return jsonResult(200, { acks: store.listAcks(deviceId, commandId) });
  });

  router.secure("GET", "/v1/dev/devices/:deviceId/telemetry", (ctx) => {
    const deviceId = ownedDeviceId(ctx.user, ctx.params["deviceId"] ?? "");
    return jsonResult(200, { telemetry: store.listTelemetry(deviceId), rejected: store.listRejected(deviceId) });
  });

  router.secure(["PUT", "POST"], CLOUD_ROUTES.devSetPlan, async (ctx) => {
    const email = ctx.params["email"] ?? "";
    const body = await ctx.parseBody(DevSetPlanRequestSchema);
    if (!store.getUser(email)) {
      throw new MockCloudError(404, "user_not_found", `Unknown user ${email}`);
    }
    store.setPlan(email, body.plan, body.status, body.expiresAt);
    const user = store.getUser(email);
    return jsonResult(200, user ? store.license(user) : {});
  });
}
