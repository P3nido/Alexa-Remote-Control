import { REMOTE_ACTION_TYPES, type RemoteActionType, type RemoteRelayDesktopApi } from "@remoterelay/shared";
import { Button } from "../../components/ui/button.js";
import { Input } from "../../components/ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.js";
import type { Translate } from "../../app/tab-props.js";
import { actionNeedsPayload, payloadForAction } from "./remote.logic.js";

export function isRemoteActionType(value: string): value is RemoteActionType {
  return (REMOTE_ACTION_TYPES as readonly string[]).includes(value);
}

export interface ActionEditorProps {
  t: Translate;
  api: Pick<RemoteRelayDesktopApi, "pickAppTarget">;
  actionType: RemoteActionType;
  payload: string;
  onChange: (actionType: RemoteActionType, payload: string) => void;
  /** Defaults to every action type (the doorbell rule excludes system_default). */
  allowedTypes?: readonly RemoteActionType[];
  label: string;
  disabled?: boolean;
}

/** Action type select + payload input (with the native app picker for `app`). */
export function ActionEditor({ t, api, actionType, payload, onChange, allowedTypes = REMOTE_ACTION_TYPES, label, disabled = false }: ActionEditorProps) {
  const pick = async () => {
    const result = await api.pickAppTarget();
    if (result.ok && result.data.path) {
      onChange(actionType, result.data.path);
    }
  };

  return (
    <div className="flex gap-2 items-center flex-wrap">
      <Select
        value={actionType}
        disabled={disabled}
        onValueChange={(value) => {
          if (isRemoteActionType(value)) {
            onChange(value, payloadForAction(value, payload));
          }
        }}
      >
        <SelectTrigger aria-label={`${label}: ${t("remote.action")}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {allowedTypes.map((type) => (
            <SelectItem key={type} value={type}>
              {t(`remote.action.${type}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {actionNeedsPayload(actionType) ? (
        <>
          <Input
            aria-label={`${label}: ${t("remote.payload")}`}
            value={payload}
            maxLength={300}
            disabled={disabled}
            onChange={(event) => onChange(actionType, event.target.value)}
          />
          {actionType === "app" ? (
            <Button variant="outline" size="sm" disabled={disabled} onClick={() => void pick()}>
              {t("remote.pickApp")}
            </Button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
