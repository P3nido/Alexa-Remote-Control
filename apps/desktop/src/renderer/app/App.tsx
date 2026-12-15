import { useEffect, useState } from "react";
import type { I18nKey } from "@remoterelay/shared";
import { getDesktopApi } from "../bridge/index.js";
import { useI18n } from "../i18n/index.js";
import { useLicense } from "../gating/index.js";
import { LockScreen } from "../lock/LockScreen.js";
import { useAlexaRtcBridge } from "../rtc/index.js";
import { DashboardTab } from "../features/dashboard/index.js";
import { MyComputersTab } from "../features/computers/index.js";
import { IntegrationsTab } from "../features/integrations/index.js";
import { SettingsTab } from "../features/settings/index.js";
import { AccountTab } from "../features/account/index.js";
import { useBootstrap } from "./useBootstrap.js";
import type { TabProps } from "./tab-props.js";
import type { BootstrapSnapshot } from "@remoterelay/shared";

export type TabId = "dashboard" | "computers" | "integrations" | "settings" | "account";

export const TABS: ReadonlyArray<{ id: TabId; labelKey: I18nKey }> = [
  { id: "dashboard", labelKey: "nav.dashboard" },
  { id: "computers", labelKey: "nav.computers" },
  { id: "integrations", labelKey: "nav.integrations" },
  { id: "settings", labelKey: "nav.settings" },
  { id: "account", labelKey: "nav.account" },
];

const api = getDesktopApi();

export function App() {
  const { snapshot, error, refresh, saveDraft } = useBootstrap(api);
  const [tab, setTab] = useState<TabId>("dashboard");
  /** null until the first snapshot arrives; the lock only gates app start, not later enabling. */
  const [unlocked, setUnlocked] = useState<boolean | null>(null);
  const { t } = useI18n(snapshot?.config.daemonSettings.language);

  useAlexaRtcBridge(api);

  useEffect(() => {
    if (snapshot && unlocked === null) {
      setUnlocked(!snapshot.config.daemonSettings.appLockEnabled);
    }
  }, [snapshot, unlocked]);

  if (!snapshot || unlocked === null) {
    return (
      <div className="rr-center">
        <p className={error ? "rr-error" : "text-muted"}>
          {error ? t("app.error.generic", { message: error }) : t("app.loading")}
        </p>
      </div>
    );
  }

  const settings = snapshot.config.daemonSettings;
  if (settings.appLockEnabled && !unlocked) {
    return <LockScreen t={t} salt={settings.appLockSalt} hash={settings.appLockHash} onUnlock={() => setUnlocked(true)} />;
  }

  return (
    <Shell snapshot={snapshot} tab={tab} onTab={setTab} refresh={refresh} saveDraft={saveDraft} />
  );
}

interface ShellProps extends Pick<TabProps, "refresh" | "saveDraft"> {
  snapshot: BootstrapSnapshot;
  tab: TabId;
  onTab: (tab: TabId) => void;
}

function Shell({ snapshot, tab, onTab, refresh, saveDraft }: ShellProps) {
  const { t } = useI18n(snapshot.config.daemonSettings.language);
  const license = useLicense(snapshot.config);
  const props: TabProps = { api, snapshot, license, t, refresh, saveDraft };

  return (
    <div className="rr-shell">
      <nav className="rr-sidebar" aria-label={t("app.title")}>
        <div className="rr-brand">{t("app.title")}</div>
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className="rr-nav-item"
            aria-current={tab === entry.id ? "page" : undefined}
            onClick={() => onTab(entry.id)}
          >
            {t(entry.labelKey)}
          </button>
        ))}
      </nav>
      <main className="rr-main">
        {tab === "dashboard" ? <DashboardTab {...props} /> : null}
        {tab === "computers" ? <MyComputersTab {...props} /> : null}
        {tab === "integrations" ? <IntegrationsTab {...props} /> : null}
        {tab === "settings" ? <SettingsTab {...props} /> : null}
        {tab === "account" ? <AccountTab {...props} /> : null}
      </main>
    </div>
  );
}
