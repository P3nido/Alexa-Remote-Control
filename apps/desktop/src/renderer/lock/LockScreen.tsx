import { useState, type FormEvent } from "react";
import { verifyAppLockPassword } from "@remoterelay/core/policy";
import { Button } from "../components/ui/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card.js";
import { Input } from "../components/ui/input.js";
import { Label } from "../components/ui/label.js";
import type { Translate } from "../app/tab-props.js";

export interface LockScreenProps {
  t: Translate;
  salt: string;
  hash: string;
  onUnlock: () => void;
}

/** UI-only lock (not a security boundary). */
export function LockScreen({ t, salt, hash, onUnlock }: LockScreenProps) {
  const [password, setPassword] = useState("");
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const valid = await verifyAppLockPassword(password, salt, hash);
    setBusy(false);
    if (valid) {
      setPassword("");
      onUnlock();
    } else {
      setWrong(true);
    }
  };

  return (
    <div className="rr-center">
      <Card>
        <CardHeader>
          <CardTitle>{t("lock.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <form className="rr-field" onSubmit={(event) => void submit(event)}>
            <Label htmlFor="lock-password">{t("settings.appLock.password")}</Label>
            <Input
              id="lock-password"
              type="password"
              autoFocus
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                setWrong(false);
              }}
            />
            {wrong ? <p className="rr-error">{t("lock.wrongPassword")}</p> : null}
            <Button type="submit" disabled={busy || password.length === 0}>
              {t("lock.unlock")}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
