import { useEffect, useState } from "react";
import type {
  CaptureDevice,
  CapturePermissionsStatus,
  I18nKey,
  PermissionState,
  PredefinedSensors,
  WebcamMultiInputCheck,
} from "@remoterelay/shared";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card.js";
import { Label } from "../../components/ui/label.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.js";
import { Switch } from "../../components/ui/switch.js";
import type { TabProps } from "../../app/tab-props.js";
import { FeatureGate } from "../../gating/FeatureGate.js";
import { buildDeviceOptions, selectedOrDefault } from "./camera.logic.js";
import { permissionTone } from "./integrations.logic.js";

const PERMISSION_KINDS = ["camera", "microphone", "screen"] as const;

const KIND_KEYS = {
  camera: "integrations.camera.kind.camera",
  microphone: "integrations.camera.kind.microphone",
  screen: "integrations.camera.kind.screen",
} as const satisfies Record<(typeof PERMISSION_KINDS)[number], I18nKey>;

const PERMISSION_STATE_KEYS = {
  granted: "integrations.camera.permission.granted",
  denied: "integrations.camera.permission.denied",
  "not-determined": "integrations.camera.permission.not-determined",
  restricted: "integrations.camera.permission.restricted",
  unknown: "integrations.camera.permission.unknown",
} as const satisfies Record<PermissionState, I18nKey>;

interface DeviceSelectProps {
  label: string;
  value: string;
  options: ReturnType<typeof buildDeviceOptions>;
  onChange: (id: string) => void;
}

function DeviceSelect({ label, value, options, onChange }: DeviceSelectProps) {
  return (
    <div className="rr-row">
      <Label>{label}</Label>
      <Select value={selectedOrDefault(value)} onValueChange={onChange}>
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function CameraCard({ api, snapshot, license, t, saveDraft }: TabProps) {
  const config = snapshot.config;
  const sensors = config.sensors;
  const [permissions, setPermissions] = useState<CapturePermissionsStatus | null>(null);
  const [devices, setDevices] = useState<CaptureDevice[]>([]);
  const [multiInput, setMultiInput] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    void api.getCapturePermissionsStatus().then((status) => alive && setPermissions(status));
    void api.getServiceCaptureDevices().then((list) => alive && setDevices(list));
    return () => {
      alive = false;
    };
  }, [api]);

  const patchPredefined = <K extends "computer_webcam" | "computer_screen">(id: K, patch: Partial<PredefinedSensors[K]>) =>
    saveDraft({
      sensors: { ...sensors, predefined: { ...sensors.predefined, [id]: { ...sensors.predefined[id], ...patch } } },
    });

  const request = async (kind: (typeof PERMISSION_KINDS)[number]) => {
    const result = await api.requestCapturePermission({ kind });
    if (result.ok) {
      setPermissions(result.data);
    }
  };

  const checkMultiInput = async () => {
    const webcamId = sensors.predefined.computer_webcam.webcamDeviceId;
    const result = await api.checkWindowsWebcamMultiInput(webcamId && webcamId !== "default" ? { deviceId: webcamId } : undefined);
    if (result.ok) {
      const check: WebcamMultiInputCheck = result.data;
      setMultiInput({ ok: check.supported, text: [check.details, ...check.inUseBy].filter(Boolean).join(" · ") });
    } else {
      setMultiInput({ ok: false, text: result.errorMessage });
    }
  };

  const defaultLabel = t("integrations.camera.defaultDevice");
  const webcam = sensors.predefined.computer_webcam;
  const screen = sensors.predefined.computer_screen;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("integrations.camera")}</CardTitle>
      </CardHeader>
      <CardContent>
        <FeatureGate license={license} feature="camera_streaming" t={t}>
          <h4 className="font-semibold">{t("integrations.camera.permissions")}</h4>
          {PERMISSION_KINDS.map((kind) => {
            const state = permissions?.[kind] ?? "unknown";
            return (
              <div key={kind} className="rr-row">
                <div className="flex gap-2 items-center">
                  <span>{t(KIND_KEYS[kind])}</span>
                  <Badge tone={permissionTone(state)}>{t(PERMISSION_STATE_KEYS[state])}</Badge>
                </div>
                {state !== "granted" ? (
                  <Button size="sm" variant="outline" onClick={() => void request(kind)}>
                    {t("integrations.camera.request")}
                  </Button>
                ) : null}
              </div>
            );
          })}

          <div className="rr-row">
            <Label htmlFor="webcam-capture">{t("integrations.sensors.computer_webcam")}</Label>
            <Switch
              id="webcam-capture"
              checked={webcam.enabled}
              onCheckedChange={(enabled) => void patchPredefined("computer_webcam", { enabled, captureEnabled: enabled })}
            />
          </div>
          <DeviceSelect
            label={t("integrations.sensors.computer_webcam")}
            value={webcam.webcamDeviceId}
            options={buildDeviceOptions(devices, "video", webcam.webcamDeviceId, defaultLabel)}
            onChange={(webcamDeviceId) => void patchPredefined("computer_webcam", { webcamDeviceId })}
          />
          <DeviceSelect
            label={t("integrations.camera.microphoneDevice")}
            value={webcam.microphoneDeviceId}
            options={buildDeviceOptions(devices, "audio", webcam.microphoneDeviceId, defaultLabel)}
            onChange={(microphoneDeviceId) => void patchPredefined("computer_webcam", { microphoneDeviceId })}
          />

          <div className="rr-row">
            <Label htmlFor="screen-capture">{t("integrations.sensors.computer_screen")}</Label>
            <Switch
              id="screen-capture"
              checked={screen.enabled}
              onCheckedChange={(enabled) => void patchPredefined("computer_screen", { enabled, captureEnabled: enabled })}
            />
          </div>
          <DeviceSelect
            label={t("integrations.sensors.computer_screen")}
            value={screen.screenDeviceId}
            options={buildDeviceOptions(devices, "screen", screen.screenDeviceId, defaultLabel)}
            onChange={(screenDeviceId) => void patchPredefined("computer_screen", { screenDeviceId })}
          />

          <div className="flex gap-2 flex-wrap">
            <Button variant="outline" onClick={() => void checkMultiInput()}>
              {t("integrations.camera.multiInputCheck")}
            </Button>
            <Button variant="outline" onClick={() => void api.openWindowsCameraSettings()}>
              {t("integrations.camera.openSettings")}
            </Button>
          </div>
          {multiInput ? <p className={multiInput.ok ? "rr-ok" : "rr-error"}>{multiInput.text}</p> : null}
        </FeatureGate>
      </CardContent>
    </Card>
  );
}
