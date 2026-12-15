import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card.js";
import { Switch } from "../../components/ui/switch.js";
import type { TabProps } from "../../app/tab-props.js";
import { FeatureGate } from "../../gating/FeatureGate.js";
import { usePolled } from "./usePolled.js";
import type { HomeAssistantBridgeStatus } from "@remoterelay/shared";

export function HomeAssistantCard({ api, snapshot, license, t, saveDraft }: TabProps) {
  const config = snapshot.config;
  const [status, setStatus] = usePolled<HomeAssistantBridgeStatus | null>(() => api.getHomeAssistantBridgeStatus(), null);

  const refreshCode = async () => {
    const result = await api.refreshHomeAssistantPairingCode({ integrationName: "homeassistant" });
    if (result.ok) {
      setStatus(result.data);
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="rr-row">
          <CardTitle>{t("integrations.homeassistant")}</CardTitle>
          <FeatureGate license={license} feature="paid_integrations" t={t}>
            <Switch
              aria-label={t("integrations.homeassistant")}
              checked={config.ecosystem.homeAssistant}
              onCheckedChange={(homeAssistant) => void saveDraft({ ecosystem: { ...config.ecosystem, homeAssistant } })}
            />
          </FeatureGate>
        </div>
        <CardDescription>{t("integrations.homeassistant.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <FeatureGate license={license} feature="paid_integrations" t={t}>
          {status ? (
            <>
              <div className="flex gap-2 flex-wrap">
                <Badge tone={status.listening ? "success" : "neutral"}>{status.listening ? t("common.on") : t("common.off")}</Badge>
                {status.port !== null ? (
                  <Badge>
                    {status.host}:{status.port}
                  </Badge>
                ) : null}
                <Badge>{t("integrations.homeassistant.pairedClients", { count: status.pairedClients })}</Badge>
              </div>
              <div className="rr-row">
                <span className="text-muted">{t("integrations.homeassistant.pairingCode")}</span>
                <span className="rr-code">{status.pairingCode ?? t("common.unknown")}</span>
              </div>
              {status.pairingCodeExpiresAt ? (
                <p className="text-sm text-muted">
                  {t("integrations.homeassistant.expires", { time: new Date(status.pairingCodeExpiresAt).toLocaleTimeString() })}
                </p>
              ) : null}
              {status.lastError ? (
                <p className="rr-error">
                  {t("integrations.alexa.lastError")}: {status.lastError}
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-muted">{t("app.loading")}</p>
          )}
          <div>
            <Button variant="outline" onClick={() => void refreshCode()}>
              {t("integrations.homeassistant.refreshCode")}
            </Button>
          </div>
        </FeatureGate>
      </CardContent>
    </Card>
  );
}
