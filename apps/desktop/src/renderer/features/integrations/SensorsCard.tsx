import { useEffect, useState } from "react";
import {
  CONFIG_LIMITS,
  CUSTOM_SENSOR_TYPES,
  REMOTE_ACTION_TYPES,
  type CustomSensorType,
  type DoorbellConfig,
  type I18nKey,
  type SensorsConfig,
} from "@remoterelay/shared";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card.js";
import { Input } from "../../components/ui/input.js";
import { Label } from "../../components/ui/label.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.js";
import { Switch } from "../../components/ui/switch.js";
import type { TabProps } from "../../app/tab-props.js";
import { FeatureGate } from "../../gating/FeatureGate.js";
import { ActionEditor } from "../remote/ActionEditor.js";
import {
  DOORBELL_ACTION_EXCLUDED,
  POLLED_SENSOR_IDS,
  addCustomSensor,
  canAddCustomSensor,
  canUseSensorType,
  minCustomPollSeconds,
  removeCustomSensor,
  setPredefinedEnabled,
  setPredefinedPollSeconds,
  updateCustomSensor,
  validateCustomSensors,
} from "./integrations.logic.js";
import { PollInput } from "./PollInput.js";

function isSensorType(value: string): value is CustomSensorType {
  return (CUSTOM_SENSOR_TYPES as readonly string[]).includes(value);
}

const SENSOR_TYPE_KEYS = {
  binary: "integrations.sensors.type.binary",
  number: "integrations.sensors.type.number",
  doorbell: "integrations.sensors.type.doorbell",
} as const satisfies Record<CustomSensorType, I18nKey>;

const DOORBELL_ACTIONS =REMOTE_ACTION_TYPES.filter((type) => type !== DOORBELL_ACTION_EXCLUDED);

export function SensorsCard({ api, snapshot, license, t, saveDraft }: TabProps) {
  const config = snapshot.config;
  const [sensors, setSensors] = useState<SensorsConfig>(config.sensors);
  const [doorbell, setDoorbell] = useState<DoorbellConfig>(config.doorbell);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setSensors(config.sensors);
    setDoorbell(config.doorbell);
  }, [config.sensors, config.doorbell]);

  const issues = validateCustomSensors(sensors.custom);
  const dirty = JSON.stringify(sensors) !== JSON.stringify(config.sensors) || JSON.stringify(doorbell) !== JSON.stringify(config.doorbell);
  const hasDoorbell = sensors.custom.some((sensor) => sensor.sensorType === "doorbell");

  const edit = (next: SensorsConfig) => {
    setSensors(next);
    setSaved(false);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("integrations.sensors")}</CardTitle>
      </CardHeader>
      <CardContent>
        <FeatureGate license={license} feature="custom_sensors" t={t}>
          {POLLED_SENSOR_IDS.map((id) => {
            const sensor = sensors.predefined[id];
            return (
              <div key={id} className="rr-row">
                <div className="flex gap-2 items-center">
                  <Switch
                    id={`sensor-${id}`}
                    checked={sensor.enabled}
                    onCheckedChange={(enabled) => edit(setPredefinedEnabled(sensors, id, enabled))}
                  />
                  <Label htmlFor={`sensor-${id}`}>{t(`integrations.sensors.${id}`)}</Label>
                </div>
                <PollInput
                  value={sensor.pollIntervalSeconds}
                  min={CONFIG_LIMITS.minPredefinedSensorPollSeconds}
                  max={CONFIG_LIMITS.maxSensorPollSeconds}
                  label={t("integrations.sensors.pollInterval", { seconds: sensor.pollIntervalSeconds })}
                  disabled={!sensor.enabled}
                  onCommit={(seconds) => edit(setPredefinedPollSeconds(sensors, id, seconds))}
                />
              </div>
            );
          })}

          <h4 className="font-semibold">{t("integrations.sensors.custom")}</h4>
          <p className="text-sm text-muted">{t("integrations.sensors.custom.limit", { max: CONFIG_LIMITS.maxCustomSensors })}</p>
          {sensors.custom.map((sensor) => (
            <div key={sensor.id} className="rr-field">
              <div className="flex gap-2 items-center flex-wrap">
                <Switch
                  aria-label={sensor.name || sensor.id}
                  checked={sensor.enabled}
                  onCheckedChange={(enabled) => edit(updateCustomSensor(sensors, sensor.id, { enabled }))}
                />
                <Input
                  aria-label={t("sources.name")}
                  placeholder={t("sources.name")}
                  value={sensor.name}
                  maxLength={80}
                  onChange={(event) => edit(updateCustomSensor(sensors, sensor.id, { name: event.target.value }))}
                />
                <Select
                  value={sensor.sensorType}
                  onValueChange={(value) => {
                    if (isSensorType(value)) {
                      edit(updateCustomSensor(sensors, sensor.id, { sensorType: value }));
                    }
                  }}
                >
                  <SelectTrigger aria-label={t("sources.type")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CUSTOM_SENSOR_TYPES.map((type) => (
                      <SelectItem key={type} value={type} disabled={!canUseSensorType(sensors.custom, type, sensor.id)}>
                        {t(SENSOR_TYPE_KEYS[type])}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <PollInput
                  value={sensor.pollIntervalSeconds}
                  min={minCustomPollSeconds(sensor.sensorType)}
                  max={CONFIG_LIMITS.maxSensorPollSeconds}
                  label={t("integrations.sensors.pollInterval", { seconds: sensor.pollIntervalSeconds })}
                  onCommit={(seconds) => edit(updateCustomSensor(sensors, sensor.id, { pollIntervalSeconds: seconds }))}
                />
                <Button size="sm" variant="ghost" onClick={() => edit(removeCustomSensor(sensors, sensor.id))}>
                  {t("common.remove")}
                </Button>
              </div>
              <Input
                aria-label={t("integrations.sensors.custom.command")}
                placeholder={t("integrations.sensors.custom.command")}
                value={sensor.command}
                maxLength={CONFIG_LIMITS.maxSensorCommandLength}
                onChange={(event) => edit(updateCustomSensor(sensors, sensor.id, { command: event.target.value }))}
              />
            </div>
          ))}
          <div className="flex gap-2 items-center">
            <Button variant="secondary" disabled={!canAddCustomSensor(sensors)} onClick={() => edit(addCustomSensor(sensors))}>
              {t("integrations.sensors.custom.add")}
            </Button>
            {hasDoorbell ? <Badge tone="info">{t("integrations.doorbell.onlyOne")}</Badge> : null}
          </div>

          <h4 className="font-semibold">{t("integrations.doorbell")}</h4>
          <div className="rr-row">
            <Label htmlFor="doorbell-enabled">{t("common.enabled")}</Label>
            <Switch
              id="doorbell-enabled"
              checked={doorbell.enabled}
              onCheckedChange={(enabled) => {
                setDoorbell({ ...doorbell, enabled });
                setSaved(false);
              }}
            />
          </div>
          <ActionEditor
            t={t}
            api={api}
            label={t("integrations.doorbell")}
            allowedTypes={DOORBELL_ACTIONS}
            actionType={doorbell.actionType === DOORBELL_ACTION_EXCLUDED ? "nothing" : doorbell.actionType}
            payload={doorbell.payload}
            onChange={(actionType, payload) => {
              setDoorbell({ ...doorbell, actionType, payload });
              setSaved(false);
            }}
          />

          <div className="flex gap-2 items-center">
            <Button
              disabled={!dirty || issues.length > 0}
              onClick={() => {
                void saveDraft({ sensors, doorbell }).then(setSaved);
              }}
            >
              {t("common.save")}
            </Button>
            {saved ? <span className="rr-ok">{t("common.saved")}</span> : null}
          </div>
        </FeatureGate>
      </CardContent>
    </Card>
  );
}
