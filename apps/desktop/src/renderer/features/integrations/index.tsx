import type { TabProps } from "../../app/tab-props.js";
import { RemoteBindingsPanel } from "../remote/RemoteBindingsPanel.js";
import { SourcesPanel } from "../remote/SourcesPanel.js";
import { AlexaCard } from "./AlexaCard.js";
import { CameraCard } from "./CameraCard.js";
import { HomeAssistantCard } from "./HomeAssistantCard.js";
import { HomeKitCard, MatterCard } from "./PairingCards.js";
import { SensorsCard } from "./SensorsCard.js";

export function IntegrationsTab(props: TabProps) {
  return (
    <div className="rr-page">
      <h2 className="rr-page-title">{props.t("integrations.title")}</h2>
      <AlexaCard {...props} />
      <HomeKitCard {...props} />
      <MatterCard {...props} />
      <HomeAssistantCard {...props} />
      <SensorsCard {...props} />
      <CameraCard {...props} />
      <RemoteBindingsPanel {...props} />
      <SourcesPanel {...props} />
    </div>
  );
}
