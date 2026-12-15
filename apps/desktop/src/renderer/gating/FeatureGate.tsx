import type { ReactNode } from "react";
import type { LicenseState, PlanFeature } from "@remoterelay/shared";
import { isFeatureAllowed } from "@remoterelay/core/policy";
import { Badge } from "../components/ui/badge.js";
import type { Translate } from "../app/tab-props.js";

export interface FeatureGateProps {
  license: LicenseState;
  feature: PlanFeature;
  t: Translate;
  children: ReactNode;
  /** Rendered when blocked; defaults to a "requires Pro or Ultimate" badge. */
  fallback?: ReactNode;
}

export function FeatureGate({ license, feature, t, children, fallback }: FeatureGateProps) {
  if (isFeatureAllowed(license, feature)) {
    return <>{children}</>;
  }
  return <>{fallback ?? <Badge tone="warning">{t("integrations.paidRequired")}</Badge>}</>;
}
