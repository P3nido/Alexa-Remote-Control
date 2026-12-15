import { ALEXA_DISPLAY_CATEGORIES, type AlexaDisplayCategory } from "@remoterelay/shared";
import { Badge } from "../../components/ui/badge.js";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card.js";
import { Label } from "../../components/ui/label.js";
import { ScrollArea } from "../../components/ui/scroll-area.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.js";
import { Switch } from "../../components/ui/switch.js";
import type { TabProps } from "../../app/tab-props.js";
import { useDaemonEvents } from "../../app/useDaemonEvents.js";
import { FeatureGate } from "../../gating/FeatureGate.js";
import { mqttTone, selectAlexaEvents } from "./integrations.logic.js";
import { usePolled } from "./usePolled.js";

const CATEGORY_KEYS = {
  fan: "integrations.alexa.category.fan",
  computer: "integrations.alexa.category.computer",
  switch: "integrations.alexa.category.switch",
} as const satisfies Record<AlexaDisplayCategory, string>;

function isCategory(value: string): value is AlexaDisplayCategory {
  return (ALEXA_DISPLAY_CATEGORIES as readonly string[]).includes(value);
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="rr-row">
      <span className="text-muted">{label}</span>
      <span className="rr-code">{value}</span>
    </div>
  );
}

export function AlexaCard({ api, snapshot, license, t, saveDraft }: TabProps) {
  const config = snapshot.config;
  // Polled every 5 s while the window is visible.
  const [status] = usePolled(() => api.getAlexaStatus(), snapshot.alexa);
  const events = useDaemonEvents(api, 100);
  const alexaEvents = selectAlexaEvents(events, 10);

  return (
    <Card>
      <CardHeader>
        <div className="rr-row">
          <CardTitle>{t("integrations.alexa")}</CardTitle>
          <Switch
            aria-label={t("integrations.alexa")}
            checked={config.ecosystem.alexa}
            onCheckedChange={(alexa) => void saveDraft({ ecosystem: { ...config.ecosystem, alexa } })}
          />
        </div>
        <CardDescription>{t("integrations.alexa.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex gap-2 flex-wrap">
          <Badge tone={status.provisioned ? "success" : "warning"}>
            {status.provisioned ? t("integrations.alexa.provisioned") : t("integrations.alexa.notProvisioned")}
          </Badge>
          {status.accountLinked === true ? <Badge tone="success">{t("integrations.alexa.accountLinked")}</Badge> : null}
          <Badge tone={mqttTone(status.mqttState)}>{t("integrations.alexa.mqttState", { state: status.mqttState })}</Badge>
          <FeatureGate license={license} feature="alexa_remote_control" t={t}>
            {null}
          </FeatureGate>
        </div>
        {status.provisioned && status.accountLinked === false ? (
          <p className="text-sm text-muted">{t("integrations.alexa.accountNotLinked")}</p>
        ) : null}

        <div className="rr-row">
          <Label>{t("integrations.alexa.displayCategory")}</Label>
          <Select
            value={config.alexa.displayCategory}
            onValueChange={(displayCategory) => {
              if (isCategory(displayCategory)) {
                void saveDraft({ alexa: { displayCategory } });
              }
            }}
          >
            <SelectTrigger aria-label={t("integrations.alexa.displayCategory")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ALEXA_DISPLAY_CATEGORIES.map((category) => (
                <SelectItem key={category} value={category}>
                  {t(CATEGORY_KEYS[category])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <h4 className="font-semibold">{t("integrations.alexa.diagnostics")}</h4>
        <Row label={t("integrations.alexa.thingName")} value={status.thingName ?? t("common.unknown")} />
        <Row label={t("integrations.alexa.endpoint")} value={status.endpoint ?? t("common.unknown")} />
        {status.topics ? (
          <>
            <Row label={t("integrations.alexa.topic.command")} value={status.topics.command} />
            <Row label={t("integrations.alexa.topic.ack")} value={status.topics.ack} />
            {status.topics.telemetry ? (
              <Row label={t("integrations.alexa.topic.telemetry")} value={status.topics.telemetry} />
            ) : null}
          </>
        ) : null}
        <Row label={t("integrations.alexa.commandsHandled")} value={String(status.commandsHandled)} />
        <Row
          label={t("integrations.alexa.lastCommand")}
          value={
            status.lastCommand
              ? `${status.lastCommand.action ?? "?"} · ${status.lastCommand.status}${status.lastCommand.errorCode ? ` · ${status.lastCommand.errorCode}` : ""} · ${new Date(status.lastCommand.at).toLocaleTimeString()}`
              : t("common.never")
          }
        />
        {status.lastError ? (
          <p className="rr-error">
            {t("integrations.alexa.lastError")}: {status.lastError}
          </p>
        ) : null}

        <h4 className="font-semibold">{t("dashboard.events")}</h4>
        {alexaEvents.length === 0 ? (
          <p className="text-muted">{t("dashboard.events.empty")}</p>
        ) : (
          <ScrollArea className="max-h-48">
            {alexaEvents.map((event) => (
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
  );
}
