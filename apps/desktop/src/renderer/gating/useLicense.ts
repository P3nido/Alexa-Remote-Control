import { useMemo } from "react";
import type { DesktopConfig, LicenseState } from "@remoterelay/shared";
import { licenseFromConfig } from "./license.js";

/** Memoized license derived from config. Re-derives whenever the config object changes. */
export function useLicense(config: DesktopConfig): LicenseState {
  return useMemo(() => licenseFromConfig(config), [config]);
}
