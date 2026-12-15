import { useEffect, useState, type FormEvent } from "react";
import type { DaemonEvent, DeviceCodeIssued, SubscriptionPlan } from "@remoterelay/shared";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card.js";
import { Input } from "../../components/ui/input.js";
import { Label } from "../../components/ui/label.js";
import type { TabProps } from "../../app/tab-props.js";

/** Version string recorded when the user accepts the legal terms. */
export const LEGAL_TERMS_VERSION = "2026-01";

const PLAN_LABEL_KEYS = {
  unknown: "account.plan.unknown",
  free: "account.plan.free",
  pro: "account.plan.pro",
  ultimate: "account.plan.ultimate",
} as const satisfies Record<SubscriptionPlan, string>;

/** Extracts the device code payload from an AUTH_DEVICE_CODE_ISSUED daemon event (null when malformed). */
export function parseDeviceCodeEvent(event: DaemonEvent): DeviceCodeIssued | null {
  if (event.type !== "AUTH_DEVICE_CODE_ISSUED") {
    return null;
  }
  const { userCode, verificationUri, verificationUriComplete, expiresAt } = event.meta;
  if (
    typeof userCode === "string" &&
    typeof verificationUri === "string" &&
    typeof verificationUriComplete === "string" &&
    typeof expiresAt === "string"
  ) {
    return { userCode, verificationUri, verificationUriComplete, expiresAt };
  }
  return null;
}

export function AccountTab({ api, snapshot, license, t, refresh }: TabProps) {
  const auth = snapshot.config.auth;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [accepted, setAccepted] = useState(auth.legalAcceptedAt !== "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deviceCode, setDeviceCode] = useState<DeviceCodeIssued | null>(null);
  const [showLegalHint, setShowLegalHint] = useState(false);

  useEffect(
    () =>
      api.onDaemonEvent((event) => {
        const issued = parseDeviceCodeEvent(event);
        if (issued) {
          setDeviceCode(issued);
        }
      }),
    [api],
  );

  const alreadyAccepted = auth.legalAcceptedAt !== "";

  const afterAuth = async (ok: boolean, errorCode: string | null, errorMessage: string | null) => {
    setBusy(false);
    setDeviceCode(null);
    if (ok) {
      setError(null);
      setPassword("");
      if (!alreadyAccepted && accepted) {
        await api.acceptLegalTerms({ version: LEGAL_TERMS_VERSION });
      }
      await refresh();
    } else if (errorCode === "INVALID_CREDENTIALS") {
      setError(t("account.error.invalidCredentials"));
    } else if (errorCode !== "CANCELLED") {
      setError(errorMessage ?? t("app.error.generic", { message: errorCode ?? "" }));
    }
  };

  const requireLegal = (): boolean => {
    if (alreadyAccepted || accepted) {
      return true;
    }
    setShowLegalHint(true);
    return false;
  };

  const signIn = async (event: FormEvent) => {
    event.preventDefault();
    if (!requireLegal()) {
      return;
    }
    setBusy(true);
    const result = await api.authSignIn({ email, password });
    await afterAuth(result.ok, result.ok ? null : result.errorCode, result.ok ? null : result.errorMessage);
  };

  const signInWithCode = async () => {
    if (!requireLegal()) {
      return;
    }
    setBusy(true);
    const result = await api.authStart({ mode: "device_code" });
    await afterAuth(result.ok, result.ok ? null : result.errorCode, result.ok ? null : result.errorMessage);
  };

  const cancel = async () => {
    await api.authCancel();
    setBusy(false);
    setDeviceCode(null);
  };

  const signOut = async () => {
    await api.authSignOut();
    await refresh();
  };

  const minutesLeft = license.trial?.remainingSeconds != null ? Math.ceil(license.trial.remainingSeconds / 60) : null;

  return (
    <div className="rr-page">
      <h2 className="rr-page-title">{t("account.title")}</h2>

      {auth.isAuthenticated ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("account.signedInAs", { email: auth.userEmail })}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-semibold">{t("account.plan")}</span>
              <Badge tone={license.paidActive ? "success" : "neutral"}>{t(PLAN_LABEL_KEYS[license.plan])}</Badge>
              <span className="text-muted text-sm">{t("account.status", { status: license.status })}</span>
            </div>
            {license.expiresAt ? (
              <p className="text-sm text-muted">{t("account.expiresAt", { date: new Date(license.expiresAt).toLocaleDateString() })}</p>
            ) : null}
            {license.trialActive && minutesLeft !== null ? <Badge tone="info">{t("account.trial.active", { minutes: minutesLeft })}</Badge> : null}
            <div className="flex gap-2 flex-wrap">
              <Button variant="outline" onClick={() => void api.openSubscriptionManagement()}>
                {t("account.manageSubscription")}
              </Button>
              <Button variant="outline" onClick={() => void api.openPricingPlans()}>
                {license.plan === "free" ? t("account.trial.start") : t("account.pricing")}
              </Button>
              <Button variant="ghost" onClick={() => void signOut()}>
                {t("account.signOut")}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{t("account.signIn")}</CardTitle>
          </CardHeader>
          <CardContent>
            <form className="flex flex-col gap-3" onSubmit={(event) => void signIn(event)}>
              <div className="rr-field">
                <Label htmlFor="account-email">{t("account.email")}</Label>
                <Input id="account-email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} />
              </div>
              <div className="rr-field">
                <Label htmlFor="account-password">{t("account.password")}</Label>
                <Input
                  id="account-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </div>
              {alreadyAccepted ? null : (
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={accepted}
                    onChange={(event) => {
                      setAccepted(event.target.checked);
                      setShowLegalHint(false);
                    }}
                  />
                  {t("account.legal.accept")}
                </label>
              )}
              {showLegalHint ? <p className="rr-error">{t("account.legal.required")}</p> : null}
              {error ? <p className="rr-error">{error}</p> : null}
              <div className="flex gap-2 flex-wrap">
                <Button type="submit" disabled={busy || email.length === 0 || password.length === 0}>
                  {t("account.signIn")}
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => void signInWithCode()}>
                  {t("account.signInWithBrowser")}
                </Button>
                {busy && deviceCode ? (
                  <Button variant="ghost" onClick={() => void cancel()}>
                    {t("common.cancel")}
                  </Button>
                ) : null}
              </div>
              {deviceCode ? (
                <p className="text-sm">
                  {t("account.deviceCode", { code: deviceCode.userCode, url: deviceCode.verificationUri })}
                </p>
              ) : null}
            </form>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t("account.mobileApps")}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => void api.openMobileAppStore("ios")}>
              iOS
            </Button>
            <Button variant="outline" onClick={() => void api.openMobileAppStore("android")}>
              Android
            </Button>
          </div>
        </CardContent>
      </Card>

      <div>
        <Button variant="ghost" size="sm" onClick={() => void api.openLegalCenter()}>
          {t("settings.legal")}
        </Button>
      </div>
    </div>
  );
}
