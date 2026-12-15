import { useEffect, useState } from "react";
import { POWER_ACTIONS, REMOTE_KEY_DEFINITIONS, type LiveCaptureState, type PowerAction } from "@remoterelay/shared";
import type { ActionResult, ExecutionResult } from "@remoterelay/shared";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card.js";
import { ScrollArea } from "../../components/ui/scroll-area.js";
import { useDaemonEvents } from "../../app/useDaemonEvents.js";
import type { TabProps } from "../../app/tab-props.js";
import { dashboardBlockReason } from "../../gating/license.js";

const POWER_LABEL_KEYS = {
  shutdown: "dashboard.power.shutdown",
  hibernate: "dashboard.power.hibernate",
  suspend: "dashboard.power.suspend",
} as const satisfies Record<PowerAction, string>;

export function DashboardTab({ api, snapshot, license, t }: TabProps) {
  const [live, setLive] = useState<LiveCaptureState | null>(null);
  const [lastResult, setLastResult] = useState<string | null>(null);
  const [lastFailed, setLastFailed] = useState(false);
  const events = useDaemonEvents(api, 20);

  useEffect(() => {
    let alive = true;
    void api.getLiveCaptureState().then((state) => {
      if (alive) {
        setLive(state);
      }
    });
    const unsubscribe = api.onLiveCaptureStateChanged(setLive);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [api]);

  const powerBlock = dashboardBlockReason(license, "remote_shutdown");
  const remoteBlock = dashboardBlockReason(license, "alexa_remote_control");
  const blockReason = powerBlock ?? remoteBlock;

  const report = (result: ActionResult<ExecutionResult>) => {
    if (result.ok) {
      setLastFailed(false);
      setLastResult(result.data.stdout || result.data.status);
    } else {
      setLastFailed(true);
      setLastResult(result.errorMessage);
    }
  };

  const power = async (action: PowerAction) => {
    report(await api.testRemoteBinding({ actionType: "system_default", payload: "", systemPowerAction: action }));
  };
  const pressKey = async (keyId: string) => {
    report(await api.triggerRemoteKey(keyId));
  };

  const mqtt = snapshot.alexa.mqttState;
  const statusKey =
    mqtt === "connected" ? "dashboard.status.online" : mqtt === "connecting" || mqtt === "reconnecting" ? "dashboard.status.connecting" : "dashboard.status.offline";
  const activeSource = snapshot.config.homeKitSourcesPreview.find((source) => source.sourceId === snapshot.config.activeSourceId);

  return (
    <div className="rr-page">
      <div className="flex items-center justify-between">
        <h2 className="rr-page-title">{t("dashboard.title")}</h2>
        <Badge tone={mqtt === "connected" ? "success" : mqtt === "connecting" || mqtt === "reconnecting" ? "warning" : "neutral"}>
          {t(statusKey)}
        </Badge>
      </div>
      <p className="text-muted">{t("dashboard.serviceConnection", { state: snapshot.serviceConnection.state })}</p>
      {activeSource ? <p className="text-muted">{t("dashboard.activeSource", { name: activeSource.sourceName })}</p> : null}

      {blockReason ? (
        <div className="rr-banner" role="alert">
          <span className="rr-banner-title">{t("dashboard.blocked")}</span>
          <span className="text-sm">{t(`dashboard.blocked.reason.${blockReason}`)}</span>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t("dashboard.powerControls")}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex gap-2 flex-wrap">
            {POWER_ACTIONS.map((action) => (
              <Button key={action} variant="outline" disabled={powerBlock !== null} onClick={() => void power(action)}>
                {t(POWER_LABEL_KEYS[action])}
              </Button>
            ))}
          </div>
          {snapshot.runtime.powerDryRun ? <p className="text-sm text-muted">{t("dashboard.power.dryRunNotice")}</p> : null}
          {lastResult ? <p className={lastFailed ? "rr-error" : "rr-ok"}>{lastResult}</p> : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("dashboard.remote")}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="rr-remote">
            {REMOTE_KEY_DEFINITIONS.filter((key) => key.keyId !== "power_toggle").map((key) => (
              <Button
                key={key.keyId}
                variant="secondary"
                size="sm"
                disabled={remoteBlock !== null}
                onClick={() => void pressKey(key.keyId)}
              >
                {key.label}
              </Button>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("dashboard.liveCapture")}</CardTitle>
        </CardHeader>
        <CardContent>
          {live && (live.webcam.active || live.screen.active) ? (
            <div className="flex gap-2 flex-wrap">
              {live.webcam.active ? <Badge tone="info">{t("dashboard.liveCapture.webcamActive")}</Badge> : null}
              {live.screen.active ? <Badge tone="info">{t("dashboard.liveCapture.screenActive")}</Badge> : null}
            </div>
          ) : (
            <p className="text-muted">{t("dashboard.liveCapture.idle")}</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("dashboard.events")}</CardTitle>
        </CardHeader>
        <CardContent>
          {events.length === 0 ? (
            <p className="text-muted">{t("dashboard.events.empty")}</p>
          ) : (
            <ScrollArea className="max-h-48">
              {events.map((event) => (
                <div key={event.id} className="rr-event">
                  <span className="rr-event-time">{new Date(event.timestamp).toLocaleTimeString()}</span>
                  <span className="rr-code">{event.type}</span>
                  <span>{event.message}</span>
                </div>
              ))}
            </ScrollArea>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
