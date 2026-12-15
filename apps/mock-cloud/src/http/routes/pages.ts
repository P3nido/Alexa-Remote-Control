import { CLOUD_ROUTES } from "@remoterelay/shared";
import type { CloudApp } from "../../app.js";
import type { UserRecord } from "../../store.js";
import { htmlResult, jsonResult, type Router } from "../router.js";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
    `<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;color:#222}` +
    `code{background:#eee;padding:.1rem .3rem;border-radius:.2rem}</style></head><body>` +
    `<h1>${escapeHtml(title)}</h1>${body}<p><small>RemoteRelay local mock cloud</small></p></body></html>`;
}

const LEGAL_SECTIONS = ["terms", "privacy", "licenses"] as const;
const PLATFORMS = ["windows", "macos", "linux"] as const;

export function registerPageRoutes(router: Router<UserRecord>, app: CloudApp): void {
  router.open("GET", CLOUD_ROUTES.health, () => jsonResult(200, { status: "ok" }));

  router.open("GET", "/device", (ctx) => {
    const requested = ctx.query.get("user_code");
    const pending = app.store.pendingDeviceCodes();
    const items = pending
      .map((p) => `<li><code>${escapeHtml(p.userCode)}</code> requested by ${escapeHtml(p.clientName)}</li>`)
      .join("");
    const hint = requested ? `<p>Requested code: <code>${escapeHtml(requested)}</code></p>` : "";
    return htmlResult(
      200,
      page(
        "Device login",
        `${hint}<p>Pending user codes. Approve one with <code>POST /v1/auth/device/approve</code> ` +
          `using the bearer token of a signed-in user.</p>${items ? `<ul>${items}</ul>` : "<p>No pending codes.</p>"}`,
      ),
    );
  });

  router.open("GET", "/billing", () =>
    htmlResult(200, page("Billing", "<p>Mock billing portal. Use the dev plan endpoint to change plans.</p>")),
  );
  router.open("GET", "/pricing", () =>
    htmlResult(
      200,
      page("Pricing", "<ul><li>Free: 1 device</li><li>Pro: 3 devices</li><li>Ultimate: 10 devices</li></ul>"),
    ),
  );
  router.open("GET", "/legal", () =>
    htmlResult(
      200,
      page(
        "Legal",
        LEGAL_SECTIONS.map((s) => `<h2 id="${s}">${escapeHtml(s)}</h2><p>Placeholder ${escapeHtml(s)} text.</p>`).join(""),
      ),
    ),
  );
  router.open("GET", "/apps/:platform", (ctx) => {
    const platform = ctx.params["platform"] ?? "";
    const known = (PLATFORMS as readonly string[]).includes(platform);
    return htmlResult(
      known ? 200 : 404,
      page("Apps", known ? `<p>Download page for <code>${escapeHtml(platform)}</code> (mock).</p>` : "<p>Unknown platform.</p>"),
    );
  });
}
