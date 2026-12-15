import { useEffect, useState } from "react";
import { APP_LOCK, SUPPORTED_LOCALES, type AppUpdateState, type AuditEntry, type DaemonSettings } from "@remoterelay/shared";
import { verifyAppLockPassword } from "@remoterelay/core/policy";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog.js";
import { Input } from "../../components/ui/input.js";
import { Label } from "../../components/ui/label.js";
import { ScrollArea } from "../../components/ui/scroll-area.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.js";
import { Switch } from "../../components/ui/switch.js";
import type { TabProps, Translate } from "../../app/tab-props.js";
import { buildDisabledLockSettings, buildEnabledLockSettings } from "../../lock/app-lock.js";
import { resolveLocale } from "../../i18n/translator.js";

/** Display names are endonyms, not translatable UI copy. */
const LOCALE_NAMES: Readonly<Record<(typeof SUPPORTED_LOCALES)[number], string>> = {
  en: "English",
  "pt-BR": "Português (Brasil)",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  it: "Italiano",
  ca: "Català",
};

interface SwitchRowProps {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

function SwitchRow({ id, label, checked, onChange }: SwitchRowProps) {
  return (
    <div className="rr-row">
      <Label htmlFor={id}>{label}</Label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

export function SettingsTab(props: TabProps) {
  const { api, snapshot, t, saveDraft, refresh } = props;
  const config = snapshot.config;
  const settings = config.daemonSettings;
  const [deviceLabel, setDeviceLabel] = useState(config.deviceLabel);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setDeviceLabel(config.deviceLabel);
  }, [config.deviceLabel]);

  const patchSettings = (patch: Partial<DaemonSettings>) => saveDraft({ daemonSettings: { ...settings, ...patch } });

  const saveLabel = async () => {
    const success = await saveDraft({ deviceLabel: deviceLabel.trim() });
    setSaved(success);
  };

  return (
    <div className="rr-page">
      <h2 className="rr-page-title">{t("settings.title")}</h2>

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.general")}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="rr-field">
            <Label htmlFor="device-label">{t("settings.deviceLabel")}</Label>
            <div className="flex gap-2">
              <Input
                id="device-label"
                value={deviceLabel}
                maxLength={80}
                onChange={(event) => {
                  setDeviceLabel(event.target.value);
                  setSaved(false);
                }}
              />
              <Button onClick={() => void saveLabel()} disabled={deviceLabel.trim() === config.deviceLabel}>
                {t("common.save")}
              </Button>
            </div>
            {saved ? <span className="rr-ok">{t("common.saved")}</span> : null}
          </div>
          <div className="rr-row">
            <Label>{t("settings.language")}</Label>
            <Select value={resolveLocale(settings.language)} onValueChange={(language) => void patchSettings({ language })}>
              <SelectTrigger aria-label={t("settings.language")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SUPPORTED_LOCALES.map((locale) => (
                  <SelectItem key={locale} value={locale}>
                    {LOCALE_NAMES[locale]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <SwitchRow
            id="launch-at-startup"
            label={t("settings.launchAtStartup")}
            checked={settings.launchAtStartup}
            onChange={(launchAtStartup) => void patchSettings({ launchAtStartup })}
          />
          <SwitchRow
            id="start-minimized"
            label={t("settings.startMinimized")}
            checked={settings.startMinimized}
            onChange={(startMinimized) => void patchSettings({ startMinimized })}
          />
          <SwitchRow
            id="close-to-tray"
            label={t("settings.closeToTray")}
            checked={settings.closeToTray}
            onChange={(closeToTray) => void patchSettings({ closeToTray })}
          />
        </CardContent>
      </Card>

      <UpdatesCard {...props} patchSettings={patchSettings} />
      <AppLockCard {...props} patchSettings={patchSettings} />

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.legal")}</CardTitle>
        </CardHeader>
        <CardContent>
          <div>
            <Button variant="outline" onClick={() => void api.openLegalCenter()}>
              {t("settings.legal")}
            </Button>
          </div>
        </CardContent>
      </Card>

      <DiagnosticsCard api={api} t={t} refresh={refresh} />
    </div>
  );
}

type PatchSettings = (patch: Partial<DaemonSettings>) => Promise<boolean>;

function updateSummary(update: AppUpdateState, t: Translate): string | null {
  switch (update.status) {
    case "available":
    case "downloading":
    case "downloaded":
      return t("settings.update.available", { version: update.availableVersion ?? "" });
    case "not_available":
      return t("settings.update.upToDate");
    case "error":
      return update.error;
    default:
      return null;
  }
}

function UpdatesCard({ api, snapshot, t, patchSettings }: TabProps & { patchSettings: PatchSettings }) {
  const settings = snapshot.config.daemonSettings;
  const update = snapshot.appUpdate;
  const [current, setCurrent] = useState(update);
  useEffect(() => setCurrent(update), [update]);
  useEffect(() => api.onAppUpdateStateChanged(setCurrent), [api]);
  const summary = updateSummary(current, t);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("settings.updates")}</CardTitle>
        <CardDescription>{current.currentVersion}</CardDescription>
      </CardHeader>
      <CardContent>
        <SwitchRow
          id="check-updates"
          label={t("settings.checkForUpdatesOnStartup")}
          checked={settings.checkForUpdatesOnStartup}
          onChange={(checkForUpdatesOnStartup) => void patchSettings({ checkForUpdatesOnStartup })}
        />
        <SwitchRow
          id="beta-updates"
          label={t("settings.preferBetaUpdates")}
          checked={settings.preferBetaUpdates}
          onChange={(preferBetaUpdates) => void patchSettings({ preferBetaUpdates })}
        />
        <div className="flex gap-2 items-center flex-wrap">
          <Button
            variant="outline"
            disabled={current.status === "disabled" || current.status === "checking"}
            onClick={() => void api.checkForAppUpdate({ manual: true }).then(setCurrent)}
          >
            {t("settings.checkNow")}
          </Button>
          {current.status === "available" ? (
            <Button onClick={() => void api.downloadAppUpdate({ manual: true }).then(setCurrent)}>
              {t("settings.update.download")}
            </Button>
          ) : null}
          {current.status === "downloaded" ? (
            <Button onClick={() => void api.installDownloadedAppUpdate({ manual: true })}>{t("settings.update.install")}</Button>
          ) : null}
          {current.status === "disabled" ? <Badge tone="neutral">{t("common.disabled")}</Badge> : null}
          {summary ? <span className="text-sm text-muted">{summary}</span> : null}
        </div>
      </CardContent>
    </Card>
  );
}

function AppLockCard({ snapshot, t, patchSettings }: TabProps & { patchSettings: PatchSettings }) {
  const settings = snapshot.config.daemonSettings;
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);

  const enable = async () => {
    const built = await buildEnabledLockSettings(settings, password, confirmation);
    if (!built.ok) {
      setError(
        built.error === "TOO_SHORT" ? t("settings.appLock.tooShort", { min: APP_LOCK.minPasswordLength }) : t("settings.appLock.mismatch"),
      );
      return;
    }
    await patchSettings(built.settings);
    setPassword("");
    setConfirmation("");
    setError(null);
  };

  const disable = async () => {
    const valid = await verifyAppLockPassword(password, settings.appLockSalt, settings.appLockHash);
    if (!valid) {
      setError(t("lock.wrongPassword"));
      return;
    }
    await patchSettings(buildDisabledLockSettings(settings));
    setPassword("");
    setError(null);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("settings.appLock")}</CardTitle>
        <CardDescription>{t("settings.appLock.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="rr-field">
          <Label htmlFor="lock-new-password">{t("settings.appLock.password")}</Label>
          <Input
            id="lock-new-password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </div>
        {settings.appLockEnabled ? null : (
          <div className="rr-field">
            <Label htmlFor="lock-confirm-password">{t("settings.appLock.confirmPassword")}</Label>
            <Input
              id="lock-confirm-password"
              type="password"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </div>
        )}
        {error ? <p className="rr-error">{error}</p> : null}
        <div>
          {settings.appLockEnabled ? (
            <Button variant="outline" onClick={() => void disable()} disabled={password.length === 0}>
              {t("settings.appLock.disable")}
            </Button>
          ) : (
            <Button onClick={() => void enable()} disabled={password.length === 0}>
              {t("settings.appLock.enable")}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function DiagnosticsCard({ api, t, refresh }: Pick<TabProps, "api" | "t" | "refresh">) {
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    void api.getAuditTrail().then((entries) => {
      if (alive) {
        setAudit(entries);
      }
    });
    const unsubscribe = api.onAuditTrailChanged(setAudit);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [api]);

  const reset = async () => {
    await api.resetConfigAndPairing();
    setConfirmOpen(false);
    await refresh();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("settings.diagnostics")}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-between">
          <span className="font-semibold">{t("settings.auditTrail")}</span>
          <Button variant="outline" size="sm" disabled={audit.length === 0} onClick={() => void api.clearAuditTrail()}>
            {t("settings.auditTrail.clear")}
          </Button>
        </div>
        {audit.length === 0 ? (
          <p className="text-muted">{t("dashboard.events.empty")}</p>
        ) : (
          <ScrollArea className="max-h-48">
            {[...audit].reverse().map((entry) => (
              <div key={entry.id} className="rr-event">
                <span className="rr-event-time">{new Date(entry.timestamp).toLocaleTimeString()}</span>
                <Badge tone={entry.outcome === "succeeded" ? "success" : "danger"}>{entry.outcome}</Badge>
                <span className="rr-code">{entry.action}</span>
                <span>{entry.detail}</span>
              </div>
            ))}
          </ScrollArea>
        )}
        <div>
          <Button variant="destructive" onClick={() => setConfirmOpen(true)}>
            {t("settings.resetAll")}
          </Button>
        </div>
        <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("settings.resetAll")}</DialogTitle>
              <DialogDescription>{t("settings.resetAll.confirm")}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirmOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button variant="destructive" onClick={() => void reset()}>
                {t("common.confirm")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
