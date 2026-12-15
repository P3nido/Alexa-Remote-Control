import { useState } from "react";
import { Button } from "../../components/ui/button.js";
import { Input } from "../../components/ui/input.js";
import type { Translate } from "../../app/tab-props.js";
import { addMacAddress, removeMacAddress } from "./computers.logic.js";

export interface MacEditorProps {
  t: Translate;
  macs: readonly string[];
  idPrefix: string;
  disabled?: boolean;
  onChange: (macs: string[]) => void;
}

/** Editable MAC list with normalization/validation (used for the current and cloud computers). */
export function MacEditor({ t, macs, idPrefix, disabled = false, onChange }: MacEditorProps) {
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);

  const add = () => {
    const result = addMacAddress(macs, draft);
    if (!result.ok) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDraft("");
    onChange(result.macs);
  };

  return (
    <div className="rr-field">
      <label className="rr-label" htmlFor={`${idPrefix}-mac`}>
        {t("computers.macAddresses")}
      </label>
      {macs.map((mac) => (
        <div key={mac} className="rr-row">
          <span className="rr-code">{mac}</span>
          <Button variant="ghost" size="sm" disabled={disabled} onClick={() => onChange(removeMacAddress(macs, mac))}>
            {t("common.remove")}
          </Button>
        </div>
      ))}
      <div className="flex gap-2">
        <Input
          id={`${idPrefix}-mac`}
          value={draft}
          placeholder="AA:BB:CC:DD:EE:FF"
          aria-invalid={invalid}
          disabled={disabled}
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalid(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              add();
            }
          }}
        />
        <Button variant="secondary" disabled={disabled || draft.trim() === ""} onClick={add}>
          {t("computers.mac.add")}
        </Button>
      </div>
      {invalid ? <span className="rr-error">{t("computers.mac.invalid")}</span> : null}
    </div>
  );
}
