import { useEffect, useMemo, useState } from "react";
import { SHORTCUT_APP_TYPES, type ShortcutApp, type ShortcutAppType } from "@remoterelay/shared";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card.js";
import { Input } from "../../components/ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.js";
import type { TabProps } from "../../app/tab-props.js";
import {
  addShortcut,
  classifySources,
  computeSourceLimit,
  isShortcutValid,
  previewSources,
  removeShortcut,
  targetRequired,
  updateShortcut,
} from "./sources.logic.js";

type PanelProps = Pick<TabProps, "api" | "snapshot" | "license" | "t" | "saveDraft">;

function isShortcutType(value: string): value is ShortcutAppType {
  return (SHORTCUT_APP_TYPES as readonly string[]).includes(value);
}

function TypeSelect({
  value,
  label,
  t,
  onChange,
}: {
  value: ShortcutAppType;
  label: string;
  t: PanelProps["t"];
  onChange: (type: ShortcutAppType) => void;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (isShortcutType(next)) {
          onChange(next);
        }
      }}
    >
      <SelectTrigger aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {SHORTCUT_APP_TYPES.map((type) => (
          <SelectItem key={type} value={type}>
            {t(`remote.action.${type}`)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function SourcesPanel({ api, snapshot, license, t, saveDraft }: PanelProps) {
  const stored = snapshot.config.shortcutsApps;
  const [draft, setDraft] = useState<ShortcutApp[]>(() => [...stored]);
  const [added, setAdded] = useState<{ name: string; type: ShortcutAppType; target: string }>({ name: "", type: "app", target: "" });
  const [runResult, setRunResult] = useState<{ id: string; text: string; failed: boolean } | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setDraft([...stored]);
  }, [stored]);

  const max = license.maxCustomSources;
  const limit = computeSourceLimit(draft, max);
  const classified = useMemo(() => classifySources(draft, max), [draft, max]);
  const preview = useMemo(() => previewSources(draft, max), [draft, max]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(stored);
  const allValid = draft.every(isShortcutValid);

  const edit = (next: ShortcutApp[]) => {
    setDraft(next);
    setSaved(false);
  };

  const run = async (shortcut: ShortcutApp) => {
    const result = await api.runShortcutApp(shortcut.id);
    setRunResult({
      id: shortcut.id,
      failed: !result.ok,
      text: result.ok ? result.data.stdout || result.data.status : result.errorMessage,
    });
  };

  const submitNew = () => {
    const next = addShortcut(draft, max, added);
    if (next) {
      edit(next);
      setAdded({ name: "", type: "app", target: "" });
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("sources.title")}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex gap-2 items-center">
          <Badge tone={limit.canAdd ? "neutral" : "warning"}>{t("sources.limit", { count: limit.count, max: limit.max })}</Badge>
          <Button
            onClick={() => {
              void saveDraft({ shortcutsApps: draft }).then(setSaved);
            }}
            disabled={!dirty || !allValid}
          >
            {t("common.save")}
          </Button>
          {saved ? <span className="rr-ok">{t("common.saved")}</span> : null}
        </div>

        {classified.map(({ shortcut, active, sourceId }) => (
          <div key={shortcut.id} className="rr-field">
            <div className="flex gap-2 items-center flex-wrap">
              <Input
                aria-label={t("sources.name")}
                value={shortcut.name}
                maxLength={80}
                onChange={(event) => edit(updateShortcut(draft, shortcut.id, { name: event.target.value }))}
              />
              <TypeSelect
                t={t}
                label={t("sources.type")}
                value={shortcut.type}
                onChange={(type) => edit(updateShortcut(draft, shortcut.id, { type }))}
              />
              {targetRequired(shortcut.type) ? (
                <Input
                  aria-label={t("sources.target")}
                  value={shortcut.target}
                  maxLength={300}
                  onChange={(event) => edit(updateShortcut(draft, shortcut.id, { target: event.target.value }))}
                />
              ) : null}
              {active ? <Badge tone="info">#{sourceId}</Badge> : <Badge tone="warning">{t("sources.inactiveAboveLimit")}</Badge>}
              <Button size="sm" variant="secondary" disabled={!active || dirty} onClick={() => void run(shortcut)}>
                {t("sources.run")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => edit(removeShortcut(draft, shortcut.id))}>
                {t("common.remove")}
              </Button>
            </div>
            {runResult?.id === shortcut.id ? <p className={runResult.failed ? "rr-error" : "rr-ok"}>{runResult.text}</p> : null}
          </div>
        ))}

        <div className="flex gap-2 items-center flex-wrap">
          <Input
            aria-label={t("sources.name")}
            placeholder={t("sources.name")}
            value={added.name}
            maxLength={80}
            onChange={(event) => setAdded({ ...added, name: event.target.value })}
          />
          <TypeSelect t={t} label={t("sources.type")} value={added.type} onChange={(type) => setAdded({ ...added, type })} />
          {targetRequired(added.type) ? (
            <Input
              aria-label={t("sources.target")}
              placeholder={t("sources.target")}
              value={added.target}
              maxLength={300}
              onChange={(event) => setAdded({ ...added, target: event.target.value })}
            />
          ) : null}
          <Button variant="secondary" disabled={!limit.canAdd || !isShortcutValid(added)} onClick={submitNew}>
            {t("sources.add")}
          </Button>
        </div>

        <div className="flex gap-2 flex-wrap">
          {preview.map((source) => (
            <Badge key={source.sourceId} tone={source.locked ? "neutral" : "info"}>
              {source.sourceId}. {source.locked ? t("sources.default") : source.sourceName}
            </Badge>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
