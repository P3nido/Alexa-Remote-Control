import type { ExecutionResult, InputAdapter, ProcessRunner, ShortcutAppType } from "@remoterelay/shared";

/** Records calls and never touches the desktop. */
export class DryRunInputAdapter implements InputAdapter {
  readonly calls: Array<
    { kind: "key"; keyId: string } | { kind: "launch"; type: ShortcutAppType; target: string }
  > = [];

  async pressRemoteKey(keyId: string): Promise<ExecutionResult> {
    this.calls.push({ kind: "key", keyId });
    return { status: "dry_run", exitCode: null, stdout: `press ${keyId}`, stderr: "" };
  }

  async launchTarget(target: { type: ShortcutAppType; target: string }): Promise<ExecutionResult> {
    this.calls.push({ kind: "launch", type: target.type, target: target.target });
    return { status: "dry_run", exitCode: null, stdout: `launch ${target.type} ${target.target}`, stderr: "" };
  }
}

/**
 * SendKeys payload per remote key (WScript.Shell). Media keys are sent as the virtual-key
 * character: 0xB3 play/pause, 0xB0 next track, 0xB1 previous track, 0xAD mute,
 * 0xAF volume up, 0xAE volume down. `null` = no desktop key equivalent.
 */
const KEY_MAP: Readonly<Record<string, string>> = {
  play_pause: "[char]0xB3",
  next_track: "[char]0xB0",
  previous_track: "[char]0xB1",
  mute_toggle: "[char]0xAD",
  vol_up: "[char]0xAF",
  vol_down: "[char]0xAE",
  up: "'{UP}'",
  down: "'{DOWN}'",
  left: "'{LEFT}'",
  right: "'{RIGHT}'",
  ok: "'{ENTER}'",
  back: "'{BACKSPACE}'",
  exit: "'{ESC}'",
  stop: "'{ESC}'",
  home: "'{HOME}'",
  info: "'{F1}'",
  channel_up: "'{PGUP}'",
  channel_down: "'{PGDN}'",
  num_0: "'0'",
  num_1: "'1'",
  num_2: "'2'",
  num_3: "'3'",
  num_4: "'4'",
  num_5: "'5'",
  num_6: "'6'",
  num_7: "'7'",
  num_8: "'8'",
  num_9: "'9'",
};

const SKIPPED = (reason: string): ExecutionResult => ({ status: "skipped", exitCode: null, stdout: "", stderr: reason });
const FAILED = (reason: string): ExecutionResult => ({ status: "failed", exitCode: null, stdout: "", stderr: reason });

/** Real desktop input via the injected ProcessRunner. Only Windows is implemented. */
export class ProcessInputAdapter implements InputAdapter {
  private readonly runner: ProcessRunner;
  private readonly platform: string;
  private readonly timeoutMs: number;

  constructor(options: { runner: ProcessRunner; platform: string; timeoutMs?: number }) {
    this.runner = options.runner;
    this.platform = options.platform;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async pressRemoteKey(keyId: string): Promise<ExecutionResult> {
    if (this.platform !== "win32") {
      return SKIPPED(`Key input is not implemented on ${this.platform}`);
    }
    const keys = KEY_MAP[keyId];
    if (keys === undefined) {
      return FAILED(`No desktop key mapping for "${keyId}"`);
    }
    const script = `(New-Object -ComObject WScript.Shell).SendKeys(${keys})`;
    return this.runner.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      timeoutMs: this.timeoutMs,
      windowsHide: true,
    });
  }

  async launchTarget(target: { type: ShortcutAppType; target: string }): Promise<ExecutionResult> {
    if (this.platform !== "win32") {
      return SKIPPED(`Launching is not implemented on ${this.platform}`);
    }
    const value = target.target.trim();
    switch (target.type) {
      case "nothing":
        return SKIPPED("Nothing to launch");
      case "app":
      case "shortcut":
        if (value === "" || CMD_METACHARS.test(value)) {
          return FAILED("Empty or unsafe launch target");
        }
        return this.runner.run("cmd.exe", ["/c", "start", "", value], {
          timeoutMs: this.timeoutMs,
          windowsHide: true,
        });
      case "web_url": {
        if (!isHttpUrl(value) || CMD_METACHARS.test(value)) {
          return FAILED("Only plain http(s) URLs may be opened");
        }
        return this.runner.run("cmd.exe", ["/c", "start", "", value], {
          timeoutMs: this.timeoutMs,
          windowsHide: true,
        });
      }
      case "terminal_command":
        if (value === "") {
          return FAILED("Empty command");
        }
        return this.runner.run(value, [], { timeoutMs: this.timeoutMs, windowsHide: true, shell: true });
    }
  }
}

/** cmd.exe metacharacters that could chain commands through `start`. */
const CMD_METACHARS = /[&|<>^"%\r\n]/;

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
