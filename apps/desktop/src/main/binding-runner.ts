import type {
  DesktopConfig,
  ExecutionResult,
  InputAdapter,
  PowerAction,
  RemoteActionType,
} from "@remoterelay/shared";
import { findActiveShortcut } from "@remoterelay/core/policy";

export interface BindingAction {
  actionType: RemoteActionType;
  payload: string;
  systemPowerAction?: PowerAction | undefined;
}

export interface RunBindingOptions {
  input: InputAdapter;
  config: DesktopConfig;
  keyId: string | null;
  action: BindingAction;
  nowMs?: number;
  /** Executes the system power action through the service (which stays dry-run unless configured otherwise). */
  power?: (action: PowerAction) => Promise<ExecutionResult>;
}

const skipped = (reason: string): ExecutionResult => ({ status: "skipped", exitCode: null, stdout: "", stderr: reason });
const failed = (reason: string): ExecutionResult => ({ status: "failed", exitCode: null, stdout: "", stderr: reason });

/** Runs one remote-binding action in the interactive user session. Never throws. */
export async function runBindingAction(options: RunBindingOptions): Promise<ExecutionResult> {
  const { action, input, config } = options;
  try {
    switch (action.actionType) {
      case "nothing":
        return skipped("Binding is set to do nothing");
      case "system_default": {
        if (action.systemPowerAction) {
          return options.power ? await options.power(action.systemPowerAction) : skipped("No power executor available");
        }
        return options.keyId ? await input.pressRemoteKey(options.keyId) : skipped("No key to press");
      }
      case "shortcut": {
        const shortcut = findActiveShortcut(config, action.payload, options.nowMs);
        if (!shortcut) {
          return failed(`SHORTCUT_NOT_FOUND: ${action.payload}`);
        }
        return await input.launchTarget({ type: shortcut.type, target: shortcut.target });
      }
      case "app":
      case "web_url":
      case "terminal_command": {
        if (!action.payload.trim()) {
          return failed("The binding has no target");
        }
        return await input.launchTarget({ type: action.actionType, target: action.payload });
      }
    }
  } catch (error) {
    return failed(error instanceof Error ? error.message : "Binding execution failed");
  }
}
