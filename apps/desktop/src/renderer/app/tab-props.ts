import type {
  BootstrapSnapshot,
  DesktopConfigDraft,
  I18nKey,
  LicenseState,
  RemoteRelayDesktopApi,
} from "@remoterelay/shared";

export type Translate = (key: I18nKey, params?: Record<string, string | number>) => string;

export interface TabProps {
  api: RemoteRelayDesktopApi;
  snapshot: BootstrapSnapshot;
  license: LicenseState;
  t: Translate;
  refresh: () => Promise<void>;
  saveDraft: (draft: DesktopConfigDraft) => Promise<boolean>;
}
