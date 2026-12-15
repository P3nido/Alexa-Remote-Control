import {
  PowerController,
  classifyServiceCommand,
  isFeatureAllowed,
  requiredFeatureForCommand,
  resolvePowerActionForConfig,
} from "@remoterelay/core";
import {
  PowerOffArgsSchema,
  SERVICE_COMMAND_ARG_SCHEMAS,
  ServiceCommandResultSchema,
  type Clock,
  type DesktopConfig,
  type ExecutionResult,
  type JsonObject,
  type LicenseState,
  type Logger,
  type PowerAction,
  type PowerStateInfo,
  type ServiceCommandRequest,
  type ServiceCommandResult,
} from "@remoterelay/shared";
import { errorMessage } from "@remoterelay/core";
import { actorForOrigin, outcomeForStatus, type AuditTrail } from "./audit.js";
import type { EventBus } from "./event-bus.js";
import { commandResult, failResult } from "./results.js";

export interface CommandHandlers {
  /** service-owned commands other than power.* (capture devices, telemetry.*, integration.*) */
  local(request: ServiceCommandRequest, name: string, args: JsonObject): Promise<ServiceCommandResult>;
  /** control-plane commands (config, auth sync, state) */
  control(request: ServiceCommandRequest, name: string, args: JsonObject): Promise<ServiceCommandResult>;
  /** user-session commands: in-process handler first, else IPC user app */
  proxy(request: ServiceCommandRequest): Promise<ServiceCommandResult>;
}

export interface CommandExecutorOptions {
  platform: string;
  clock: Clock;
  logger: Logger;
  power: PowerController;
  events: EventBus;
  audit: AuditTrail;
  getConfig: () => DesktopConfig;
  getLicense: () => LicenseState;
  handlers: CommandHandlers;
  /** called whenever the tracked power state changes (telemetry hook) */
  onPowerState: (info: PowerStateInfo) => void;
}

const POWER_ACTIONS_BY_COMMAND: Readonly<Record<string, PowerAction>> = {
  "power.shutdown": "shutdown",
  "power.hibernate": "hibernate",
  "power.suspend": "suspend",
};

/** route -> license gate -> args validation -> service / proxy / control plane. Never throws. */
export class CommandExecutor {
  private readonly options: CommandExecutorOptions;
  private powerState: PowerStateInfo;

  constructor(options: CommandExecutorOptions) {
    this.options = options;
    this.powerState = { state: "on", updatedAt: options.clock.now().toISOString(), reason: "service_started" };
  }

  getPowerState(): PowerStateInfo {
    return { ...this.powerState };
  }

  async execute(request: ServiceCommandRequest): Promise<ServiceCommandResult> {
    let result: ServiceCommandResult;
    let routed = false;
    try {
      result = await this.route(request);
      routed = true;
    } catch (error) {
      this.options.logger.error("command execution crashed", {
        commandName: request.commandName,
        message: errorMessage(error),
      });
      result = failResult(request, "service", "FAILED", "INTERNAL_ERROR", errorMessage(error));
    }
    if (routed && result.route === "control_plane") {
      return result;
    }
    this.audit(request, result);
    return result;
  }

  private audit(request: ServiceCommandRequest, result: ServiceCommandResult): void {
    this.options.events.track(
      this.options.audit.record({
        actor: actorForOrigin(request.origin),
        action: request.commandName,
        commandId: request.commandId,
        outcome: outcomeForStatus(result.status),
        detail: result.errorCode ?? result.status,
      }),
    );
  }

  private async route(request: ServiceCommandRequest): Promise<ServiceCommandResult> {
    const decision = classifyServiceCommand(request.commandName, this.options.platform);
    const name = decision.commandName;
    if (decision.route === "unsupported") {
      return failResult(request, "unsupported", "UNSUPPORTED", decision.reasonCode, `Command ${name} is not supported`);
    }

    const feature = requiredFeatureForCommand(name, request.origin);
    if (feature !== null) {
      const license = this.options.getLicense();
      if (!isFeatureAllowed(license, feature)) {
        return failResult(
          request,
          decision.route,
          "REJECTED",
          "PLAN_REQUIRED",
          `Feature ${feature} requires a paid plan (${license.blockedReason ?? "PLAN_REQUIRED"})`,
        );
      }
    }

    const args: JsonObject = request.args;
    const schema = SERVICE_COMMAND_ARG_SCHEMAS[name];
    if (schema) {
      const parsed = schema.safeParse(request.args);
      if (!parsed.success) {
        return failResult(
          request,
          decision.route,
          "INVALID",
          "INVALID_ARGS",
          parsed.error.issues[0]?.message ?? "Invalid arguments",
        );
      }
      const validated: unknown = parsed.data;
      if (name.startsWith("power.")) {
        return this.executePower(request, name, PowerOffArgsSchema.parse(validated));
      }
    }

    switch (decision.route) {
      case "service":
        return this.options.handlers.local(request, name, args);
      case "control_plane":
        return this.options.handlers.control(request, name, args);
      case "service_proxy_user_app": {
        const proxied = await this.options.handlers.proxy({ ...request, args });
        const checked = ServiceCommandResultSchema.safeParse(proxied);
        if (!checked.success) {
          return failResult(request, "service_proxy_user_app", "FAILED", "INTERNAL_ERROR", "Invalid proxy result");
        }
        return checked.data;
      }
    }
  }

  private async executePower(
    request: ServiceCommandRequest,
    name: string,
    args: { force: boolean; mode?: PowerAction | undefined },
  ): Promise<ServiceCommandResult> {
    const { power, clock, events } = this.options;
    const action: PowerAction =
      POWER_ACTIONS_BY_COMMAND[name] ?? args.mode ?? resolvePowerActionForConfig(this.options.getConfig());
    const execution: ExecutionResult = await power.execute(action, { force: args.force });
    const now = clock.now().toISOString();

    if (execution.status === "dry_run") {
      events.emit({
        level: "info",
        type: "POWER_ACTION_DRY_RUN",
        message: `Power action ${action} simulated (dry run)`,
        meta: { action, commandId: request.commandId },
      });
      return commandResult(request, "service", {
        status: "SUCCEEDED",
        ok: true,
        execution,
        powerState: this.getPowerState(),
      });
    }
    if (execution.status === "completed") {
      this.powerState = { state: "off", updatedAt: now, reason: action };
      events.emit({
        level: "warn",
        type: "POWER_ACTION_EXECUTED",
        message: `Power action ${action} executed`,
        meta: { action, commandId: request.commandId },
      });
      this.options.onPowerState(this.getPowerState());
      return commandResult(request, "service", {
        status: "SUCCEEDED",
        ok: true,
        execution,
        powerState: this.getPowerState(),
      });
    }
    return commandResult(request, "service", {
      status: "FAILED",
      ok: false,
      errorCode: "EXECUTION_FAILED",
      errorMessage: (execution.stderr || `Power action ${action} ${execution.status}`).slice(0, 256),
      execution,
    });
  }
}
