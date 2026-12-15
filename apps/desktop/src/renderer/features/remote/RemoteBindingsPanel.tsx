import { useEffect, useMemo, useState } from "react";
import { POWER_ACTIONS, REMOTE_KEY_DEFINITIONS, type PowerAction, type RemoteBinding } from "@remoterelay/shared";
import { Button } from "../../components/ui/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.js";
import type { TabProps } from "../../app/tab-props.js";
import { FeatureGate } from "../../gating/FeatureGate.js";
import { ActionEditor } from "./ActionEditor.js";
import {
  bindingsEqual,
  buildTestPayload,
  ensureAllKeys,
  removeSourceOverride,
  setBindingAction,
  setBindingPayload,
  setPowerAction,
  setSourceOverride,
} from "./remote.logic.js";

type PanelProps = Pick<TabProps, "api" | "snapshot" | "license" | "t" | "refresh" | "saveDraft">;

const POWER_LABEL_KEYS = {
  shutdown: "dashboard.power.shutdown",
  hibernate: "dashboard.power.hibernate",
  suspend: "dashboard.power.suspend",
} as const satisfies Record<PowerAction, string>;

function isPowerAction(value: string): value is PowerAction {
  return (POWER_ACTIONS as readonly string[]).includes(value);
}


export function RemoteBindingsPanel(props: PanelProps) {
  const { api, snapshot, license, t, refresh, saveDraft } = props;
  const stored = snapshot.config.remoteBindings;
  const [draft, setDraft] = useState<RemoteBinding[]>(() => ensureAllKeys(stored));
  const [testResult, setTestResult] = useState<{ keyId: string; text: string; failed: boolean } | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setDraft(ensureAllKeys(stored));
  }, [stored]);

  const dirty = useMemo(() => !bindingsEqual(draft, ensureAllKeys(stored)), [draft, stored]);
  const customSources = snapshot.config.homeKitSourcesPreview.filter((source) => !source.locked);

  const edit = (next: RemoteBinding[]) => {
    setDraft(next);
    setSaved(false);
  };

  const test = async (binding: RemoteBinding, override?: { actionType: RemoteBinding["actionType"]; payload: string }) => {
    const result = await api.testRemoteBinding(buildTestPayload(binding, override));
    setTestResult({
      keyId: binding.keyId,
      failed: !result.ok,
      text: result.ok ? result.data.stdout || result.data.status : result.errorMessage,
    });
  };

  const save = async () => {
    setSaved(await saveDraft({ remoteBindings: draft }));
  };

  const reset = async () => {
    const result = await api.resetRemoteBindingsToDefault();
    if (result.ok) {
      setSaved(false);
      await refresh();
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("remote.title")}</CardTitle>
      </CardHeader>
      <CardContent>
        <FeatureGate license={license} feature="custom_actions" t={t}>
          <div className="flex gap-2 items-center">
            <Button onClick={() => void save()} disabled={!dirty}>
              {t("common.save")}
            </Button>
            <Button variant="outline" onClick={() => void reset()}>
              {t("remote.resetDefaults")}
            </Button>
            {saved ? <span className="rr-ok">{t("common.saved")}</span> : null}
          </div>
          {REMOTE_KEY_DEFINITIONS.map((definition) => {
            const binding = draft.find((entry) => entry.keyId === definition.keyId);
            if (!binding) {
              return null;
            }
            return (
              <div key={binding.keyId} className="rr-field">
                <div className="rr-row">
                  <strong>
                    {t("remote.key")}: {definition.label}
                  </strong>
                  <Button size="sm" variant="secondary" onClick={() => void test(binding)}>
                    {t("common.test")}
                  </Button>
                </div>
                <ActionEditor
                  t={t}
                  api={api}
                  label={definition.label}
                  actionType={binding.actionType}
                  payload={binding.payload}
                  onChange={(actionType, payload) =>
                    edit(setBindingPayload(setBindingAction(draft, binding.keyId, actionType), binding.keyId, payload))
                  }
                />
                {binding.keyId === "power_toggle" && binding.actionType === "system_default" ? (
                  <div className="rr-row">
                    <span>{t("remote.powerAction")}</span>
                    <Select
                      value={binding.systemPowerAction ?? POWER_ACTIONS[0]}
                      onValueChange={(value) => {
                        if (isPowerAction(value)) {
                          edit(setPowerAction(draft, binding.keyId, value));
                        }
                      }}
                    >
                      <SelectTrigger aria-label={t("remote.powerAction")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {POWER_ACTIONS.map((action) => (
                          <SelectItem key={action} value={action}>
                            {t(POWER_LABEL_KEYS[action])}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}
                {customSources.length > 0 ? (
                  <details>
                    <summary>{t("remote.sourceOverrides")}</summary>
                    {customSources.map((source) => {
                      const override = binding.sourceOverrides.find((entry) => entry.sourceId === source.sourceId);
                      return (
                        <div key={source.sourceId} className="rr-field">
                          <div className="rr-row">
                            <span>{source.sourceName}</span>
                            {override ? (
                              <div className="flex gap-2">
                                <Button size="sm" variant="secondary" onClick={() => void test(binding, override)}>
                                  {t("common.test")}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => edit(removeSourceOverride(draft, binding.keyId, source.sourceId))}
                                >
                                  {t("common.remove")}
                                </Button>
                              </div>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => edit(setSourceOverride(draft, binding.keyId, source.sourceId, binding.actionType, binding.payload))}
                              >
                                {t("common.add")}
                              </Button>
                            )}
                          </div>
                          {override ? (
                            <ActionEditor
                              t={t}
                              api={api}
                              label={`${definition.label} / ${source.sourceName}`}
                              actionType={override.actionType}
                              payload={override.payload}
                              onChange={(actionType, payload) =>
                                edit(setSourceOverride(draft, binding.keyId, source.sourceId, actionType, payload))
                              }
                            />
                          ) : null}
                        </div>
                      );
                    })}
                  </details>
                ) : null}
                {testResult?.keyId === binding.keyId ? (
                  <p className={testResult.failed ? "rr-error" : "rr-ok"}>{testResult.text}</p>
                ) : null}
              </div>
            );
          })}
        </FeatureGate>
      </CardContent>
    </Card>
  );
}
