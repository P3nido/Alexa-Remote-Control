import { useEffect, useState } from "react";
import { CLOUD_PLATFORMS, type ActionResult, type CloudDevice, type CloudPlatform } from "@remoterelay/shared";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card.js";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.js";
import { Switch } from "../../components/ui/switch.js";
import type { TabProps } from "../../app/tab-props.js";
import {
  PLATFORM_LABELS,
  computeActiveWindow,
  isDisabledByPlan,
  sortDevices,
  validateDisplayName,
} from "./computers.logic.js";
import { MacEditor } from "./MacEditor.js";

function isPlatform(value: string): value is CloudPlatform {
  return (CLOUD_PLATFORMS as readonly string[]).includes(value);
}

export function MyComputersTab({ api, snapshot, t, refresh, saveDraft }: TabProps) {
  const config = snapshot.config;
  const [error, setError] = useState<string | null>(null);
  const [syncedCount, setSyncedCount] = useState<number | null>(null);
  const [newName, setNewName] = useState("");
  const [newPlatform, setNewPlatform] = useState<CloudPlatform>("windows");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<CloudDevice | null>(null);

  const devices = sortDevices(config.cloudDevices, config.cloudDeviceId);
  const activeWindow = computeActiveWindow(config.cloudDevices);

  useEffect(() => {
    setError(null);
  }, [config.updatedAt]);

  const run = async (action: () => Promise<ActionResult<unknown>>) => {
    const result = await action();
    if (result.ok) {
      setError(null);
      await refresh();
    } else {
      setError(result.errorMessage);
    }
    return result.ok;
  };

  const addDevice = async () => {
    const name = validateDisplayName(newName);
    if (name === null) {
      return;
    }
    if (await run(() => api.upsertCloudDevice({ displayName: name, platform: newPlatform }))) {
      setNewName("");
    }
  };

  const commitRename = async () => {
    if (!renaming) {
      return;
    }
    const name = validateDisplayName(renaming.name);
    if (name === null) {
      return;
    }
    if (await run(() => api.upsertCloudDevice({ id: renaming.id, displayName: name }))) {
      setRenaming(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) {
      return;
    }
    const target = deleting;
    setDeleting(null);
    await run(() => api.deleteCloudDevice({ id: target.id }));
  };

  const syncMacs = async () => {
    const result = await api.syncCurrentComputerMacs();
    if (result.ok) {
      setSyncedCount(result.data.macAddresses.length);
      setError(null);
      await refresh();
    } else {
      setError(result.errorMessage);
    }
  };

  return (
    <div className="rr-page">
      <h2 className="rr-page-title">{t("computers.title")}</h2>
      {error ? (
        <p className="rr-error" role="alert">
          {t("app.error.generic", { message: error })}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t("computers.current")}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="rr-row">
            <span>{config.deviceLabel}</span>
            <Badge tone="info">{snapshot.runtime.hostname}</Badge>
          </div>
          <MacEditor
            t={t}
            idPrefix="current"
            macs={config.macAddresses}
            onChange={(macAddresses) => void saveDraft({ macAddresses })}
          />
          <div className="flex gap-2 items-center">
            <Button variant="outline" onClick={() => void syncMacs()}>
              {t("computers.mac.syncCurrent")}
            </Button>
            {syncedCount !== null ? <span className="rr-ok">{t("computers.mac.synced", { count: syncedCount })}</span> : null}
          </div>
          <p className="text-sm text-muted">{t("computers.wakeHint")}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("computers.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          {activeWindow.max > 0 ? (
            <p className="text-muted">{t("computers.activeWindow", { active: activeWindow.active, max: activeWindow.max })}</p>
          ) : null}
          {devices.length === 0 ? <p className="text-muted">{t("computers.empty")}</p> : null}
          {devices.map((device) => {
            const isCurrent = device.id === config.cloudDeviceId;
            const editing = renaming?.id === device.id ? renaming : null;
            const blocked = isDisabledByPlan(device);
            return (
              <div key={device.id} className="rr-field">
                <div className="rr-row">
                  <div className="flex gap-2 items-center flex-wrap">
                    {editing ? (
                      <Input
                        aria-label={t("computers.displayName")}
                        value={editing.name}
                        maxLength={80}
                        onChange={(event) => setRenaming({ id: device.id, name: event.target.value })}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            void commitRename();
                          }
                        }}
                      />
                    ) : (
                      <strong>{device.displayName}</strong>
                    )}
                    <Badge>{PLATFORM_LABELS[device.platform]}</Badge>
                    {isCurrent ? <Badge tone="info">{t("computers.current")}</Badge> : null}
                    {blocked ? <Badge tone="warning">{t("computers.disabledByPlan")}</Badge> : null}
                  </div>
                  <div className="flex gap-2 items-center">
                    {editing ? (
                      <>
                        <Button size="sm" onClick={() => void commitRename()} disabled={validateDisplayName(editing.name) === null}>
                          {t("common.save")}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setRenaming(null)}>
                          {t("common.cancel")}
                        </Button>
                      </>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => setRenaming({ id: device.id, name: device.displayName })}>
                        {t("computers.rename")}
                      </Button>
                    )}
                    <Label htmlFor={`active-${device.id}`}>{t("computers.active")}</Label>
                    <Switch
                      id={`active-${device.id}`}
                      checked={device.isActive}
                      disabled={blocked}
                      onCheckedChange={(isActive) =>
                        void run(() => api.upsertCloudDevice({ id: device.id, displayName: device.displayName, isActive }))
                      }
                    />
                    <Button size="sm" variant="destructive" onClick={() => setDeleting(device)}>
                      {t("common.delete")}
                    </Button>
                  </div>
                </div>
                {!isCurrent ? (
                  <MacEditor
                    t={t}
                    idPrefix={`device-${device.id}`}
                    macs={device.macAddresses}
                    onChange={(macAddresses) =>
                      void run(() => api.upsertCloudDevice({ id: device.id, displayName: device.displayName, macAddresses }))
                    }
                  />
                ) : null}
              </div>
            );
          })}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("computers.add")}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex gap-2 items-end flex-wrap">
            <div className="rr-field">
              <Label htmlFor="new-computer-name">{t("computers.displayName")}</Label>
              <Input id="new-computer-name" value={newName} maxLength={80} onChange={(event) => setNewName(event.target.value)} />
            </div>
            <div className="rr-field">
              <Label>{t("computers.platform")}</Label>
              <Select
                value={newPlatform}
                onValueChange={(value) => {
                  if (isPlatform(value)) {
                    setNewPlatform(value);
                  }
                }}
              >
                <SelectTrigger aria-label={t("computers.platform")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CLOUD_PLATFORMS.map((platform) => (
                    <SelectItem key={platform} value={platform}>
                      {PLATFORM_LABELS[platform]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button onClick={() => void addDevice()} disabled={validateDisplayName(newName) === null}>
              {t("common.add")}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Dialog open={deleting !== null} onOpenChange={(open) => (open ? undefined : setDeleting(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("common.delete")}</DialogTitle>
            <DialogDescription>{t("computers.delete.confirm", { name: deleting?.displayName ?? "" })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              {t("common.cancel")}
            </Button>
            <Button variant="destructive" onClick={() => void confirmDelete()}>
              {t("common.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
