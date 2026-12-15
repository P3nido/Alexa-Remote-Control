import { useEffect, useState } from "react";
import { MATTER_MODES, type IntegrationStatus, type MatterMode } from "@remoterelay/shared";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card.js";
import { Label } from "../../components/ui/label.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.js";
import { Switch } from "../../components/ui/switch.js";
import type { TabProps } from "../../app/tab-props.js";
import { FeatureGate } from "../../gating/FeatureGate.js";

const MODE_KEYS = {
  remote: "integrations.matter.mode.remote",
  switches: "integrations.matter.mode.switches",
} as const satisfies Record<MatterMode, string>;

function isMatterMode(value: string): value is MatterMode {
  return (MATTER_MODES as readonly string[]).includes(value);
}

function useIntegrationStatus(load: () => Promise<IntegrationStatus>): [IntegrationStatus | null, (status: IntegrationStatus) => void] {
  const [status, setStatus] = useState<IntegrationStatus | null>(null);
  useEffect(() => {
    let alive = true;
    void load().then((next) => {
      if (alive) {
        setStatus(next);
      }
    });
    return () => {
      alive = false;
    };
    // load is a stable api method for the lifetime of the tab
  }, []);
  return [status, setStatus];
}

function PairingSummary({ status, t }: { status: IntegrationStatus | null; t: TabProps["t"] }) {
  if (!status) {
    return <p className="text-muted">{t("app.loading")}</p>;
  }
  return (
    <>
      <div className="flex gap-2 flex-wrap">
        <Badge tone={status.state === "running" ? "success" : status.state === "error" ? "danger" : "neutral"}>{status.state}</Badge>
        {status.pairing?.paired ? <Badge tone="success">{status.integration}</Badge> : null}
      </div>
      {status.state === "stub" ? <p className="text-sm text-muted">{t("integrations.homekit.notAvailable")}</p> : null}
      {status.message ? <p className="text-sm text-muted">{status.message}</p> : null}
    </>
  );
}

export function HomeKitCard({ api, snapshot, license, t, saveDraft }: TabProps) {
  const config = snapshot.config;
  const [status, setStatus] = useIntegrationStatus(() => api.getHomeKitStatus());
  const reset = async () => {
    const result = await api.resetHomeKitPairingData();
    if (result.ok) {
      setStatus(result.data);
    }
  };
  return (
    <Card>
      <CardHeader>
        <div className="rr-row">
          <CardTitle>{t("integrations.homekit")}</CardTitle>
          <FeatureGate license={license} feature="paid_integrations" t={t}>
            <Switch
              aria-label={t("integrations.homekit")}
              checked={config.ecosystem.appleHome}
              onCheckedChange={(appleHome) => void saveDraft({ ecosystem: { ...config.ecosystem, appleHome } })}
            />
          </FeatureGate>
        </div>
      </CardHeader>
      <CardContent>
        <FeatureGate license={license} feature="paid_integrations" t={t}>
          <PairingSummary status={status} t={t} />
          <div className="rr-row">
            <span className="text-muted">{t("integrations.homekit.pin")}</span>
            <span className="rr-code">{status?.pairing?.setupCode ?? config.homeKitIdentity.pincode}</span>
          </div>
          <div>
            <Button variant="outline" onClick={() => void reset()}>
              {t("integrations.homekit.resetPairing")}
            </Button>
          </div>
        </FeatureGate>
      </CardContent>
    </Card>
  );
}

export function MatterCard({ api, snapshot, license, t, saveDraft }: TabProps) {
  const config = snapshot.config;
  const [status, setStatus] = useIntegrationStatus(() => api.getMatterStatus());
  const reset = async () => {
    const result = await api.resetMatterPairingData();
    if (result.ok) {
      setStatus(result.data);
    }
  };
  return (
    <Card>
      <CardHeader>
        <div className="rr-row">
          <CardTitle>{t("integrations.matter")}</CardTitle>
          <FeatureGate license={license} feature="paid_integrations" t={t}>
            <Switch
              aria-label={t("integrations.matter")}
              checked={config.ecosystem.matter}
              onCheckedChange={(matter) => void saveDraft({ ecosystem: { ...config.ecosystem, matter } })}
            />
          </FeatureGate>
        </div>
      </CardHeader>
      <CardContent>
        <FeatureGate license={license} feature="paid_integrations" t={t}>
          <PairingSummary status={status} t={t} />
          {status?.pairing?.setupCode ? (
            <div className="rr-row">
              <span className="text-muted">{t("integrations.homekit.pin")}</span>
              <span className="rr-code">{status.pairing.setupCode}</span>
            </div>
          ) : null}
          <div className="rr-row">
            <Label>{t("integrations.matter.mode")}</Label>
            <Select
              value={config.matter.mode}
              onValueChange={(mode) => {
                if (isMatterMode(mode)) {
                  void saveDraft({ matter: { mode } });
                }
              }}
            >
              <SelectTrigger aria-label={t("integrations.matter.mode")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MATTER_MODES.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {t(MODE_KEYS[mode])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Button variant="outline" onClick={() => void reset()}>
              {t("integrations.matter.resetPairing")}
            </Button>
          </div>
        </FeatureGate>
      </CardContent>
    </Card>
  );
}

