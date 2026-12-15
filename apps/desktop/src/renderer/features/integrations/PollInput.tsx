import { useEffect, useState } from "react";
import { Input } from "../../components/ui/input.js";

export interface PollInputProps {
  value: number;
  min: number;
  max: number;
  label: string;
  disabled?: boolean;
  onCommit: (seconds: number) => void;
}

/** Number input that commits (clamped by the caller) on blur / Enter. */
export function PollInput({ value, min, max, label, disabled = false, onCommit }: PollInputProps) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText(String(value));
  }, [value]);

  const commit = () => {
    const parsed = Number.parseInt(text, 10);
    onCommit(Number.isFinite(parsed) ? parsed : value);
  };

  return (
    <Input
      type="number"
      aria-label={label}
      title={label}
      min={min}
      max={max}
      value={text}
      disabled={disabled}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          commit();
        }
      }}
    />
  );
}
