import {
  CLOUD_ROUTES,
  InteractionEventsRequestSchema,
  LegalAcceptanceRequestSchema,
  ProfileLocationRequestSchema,
  type CloudBilling,
  type InteractionCloudState,
  type Profile,
} from "@remoterelay/shared";
import type { CloudApp } from "../../app.js";
import type { UserRecord } from "../../store.js";
import { jsonResult, type Router } from "../router.js";

function profileOf(user: UserRecord): Profile {
  return {
    userId: user.id,
    email: user.email,
    displayName: user.displayName,
    locale: user.locale,
    country: user.country,
    legalAcceptedAt: user.legalAcceptedAt,
    legalAcceptedVersion: user.legalAcceptedVersion,
    createdAt: user.createdAt,
  };
}

function interactionState(user: UserRecord): InteractionCloudState {
  return { lastInteractionAt: user.lastInteractionAt, counters: { ...user.counters } };
}

export function registerMeRoutes(router: Router<UserRecord>, app: CloudApp): void {
  const { store } = app;

  router.secure("GET", CLOUD_ROUTES.meProfile, (ctx) => jsonResult(200, profileOf(ctx.user)));

  router.secure(["PUT", "POST", "PATCH"], CLOUD_ROUTES.meProfileLocation, async (ctx) => {
    const body = await ctx.parseBody(ProfileLocationRequestSchema);
    store.updateUser(ctx.user, (user) => {
      user.country = body.country.toUpperCase();
      user.region = body.region ?? null;
    });
    return jsonResult(200, profileOf(ctx.user));
  });

  router.secure(["POST", "PUT"], CLOUD_ROUTES.meProfileLegalAcceptance, async (ctx) => {
    const body = await ctx.parseBody(LegalAcceptanceRequestSchema);
    store.updateUser(ctx.user, (user) => {
      user.legalAcceptedAt = new Date().toISOString();
      user.legalAcceptedVersion = body.version;
    });
    return jsonResult(200, profileOf(ctx.user));
  });

  router.secure("GET", CLOUD_ROUTES.meLicense, (ctx) => jsonResult(200, store.license(ctx.user)));

  router.secure("POST", CLOUD_ROUTES.meTrialStart, (ctx) => jsonResult(200, store.startTrial(ctx.user)));

  router.secure("GET", CLOUD_ROUTES.meBilling, (ctx) => {
    const billing: CloudBilling = {
      plan: ctx.user.plan,
      status: ctx.user.status,
      currentPeriodEnd: ctx.user.expiresAt,
      cancelAtPeriodEnd: false,
      managementUrl: `${app.httpUrl}/billing`,
      pricingUrl: `${app.httpUrl}/pricing`,
    };
    return jsonResult(200, billing);
  });

  router.secure("GET", CLOUD_ROUTES.meInteractionCloudState, (ctx) => jsonResult(200, interactionState(ctx.user)));

  router.secure("POST", CLOUD_ROUTES.meInteractionEvents, async (ctx) => {
    const body = await ctx.parseBody(InteractionEventsRequestSchema);
    store.updateUser(ctx.user, (user) => {
      for (const event of body.events) {
        user.counters[event.type] = (user.counters[event.type] ?? 0) + 1;
        user.lastInteractionAt = event.at;
      }
    });
    return jsonResult(200, interactionState(ctx.user));
  });
}
