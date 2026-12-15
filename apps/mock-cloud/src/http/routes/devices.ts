import {
  CLOUD_ROUTES,
  DeviceUpsertRequestSchema,
  ProvisionFinalizeRequestSchema,
  ProvisionIntentRequestSchema,
} from "@remoterelay/shared";
import type { CloudApp } from "../../app.js";
import type { UserRecord } from "../../store.js";
import { jsonResult, type Router } from "../router.js";

export function registerDeviceRoutes(router: Router<UserRecord>, app: CloudApp): void {
  const { store } = app;

  router.secure("GET", CLOUD_ROUTES.devices, (ctx) => jsonResult(200, { devices: store.listDevices(ctx.user) }));

  router.secure("POST", CLOUD_ROUTES.devices, async (ctx) => {
    const body = await ctx.parseBody(DeviceUpsertRequestSchema);
    const existed = body.id !== undefined && store.listDevices(ctx.user).some((d) => d.id === body.id);
    return jsonResult(existed ? 200 : 201, store.upsertDevice(ctx.user, null, body));
  });

  router.secure("GET", CLOUD_ROUTES.device, (ctx) =>
    jsonResult(200, store.getDevice(ctx.user, ctx.params["deviceId"] ?? "")),
  );

  router.secure("PUT", CLOUD_ROUTES.device, async (ctx) => {
    const deviceId = ctx.params["deviceId"] ?? "";
    const body = await ctx.parseBody(DeviceUpsertRequestSchema);
    const existed = store.listDevices(ctx.user).some((d) => d.id === deviceId);
    return jsonResult(existed ? 200 : 201, store.upsertDevice(ctx.user, deviceId, body));
  });

  router.secure("DELETE", CLOUD_ROUTES.device, (ctx) => {
    app.removeDevice(ctx.user, ctx.params["deviceId"] ?? "");
    return jsonResult(200, { deleted: true });
  });

  router.secure("GET", CLOUD_ROUTES.alexaAccountLinking, (ctx) => jsonResult(200, app.accountLinking(ctx.user)));

  router.secure("GET", CLOUD_ROUTES.deviceAlexaIntegration, (ctx) =>
    jsonResult(200, app.deviceIntegration(ctx.user, ctx.params["deviceId"] ?? "")),
  );

  router.secure("POST", CLOUD_ROUTES.deviceAlexaProvisionIntents, async (ctx) => {
    const body = await ctx.parseBody(ProvisionIntentRequestSchema);
    return jsonResult(201, app.createProvisionIntent(ctx.user, ctx.params["deviceId"] ?? "", body));
  });

  router.secure("POST", CLOUD_ROUTES.deviceAlexaProvisionFinalize, async (ctx) => {
    const body = await ctx.parseBody(ProvisionFinalizeRequestSchema);
    return jsonResult(
      200,
      app.finalizeProvisionIntent(ctx.user, ctx.params["deviceId"] ?? "", ctx.params["intentId"] ?? "", body),
    );
  });
}
