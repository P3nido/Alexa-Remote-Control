import type { ExecutionResult, Logger, PowerAction, ProcessRunner } from "@remoterelay/shared";
import { createPowerCommand } from "./commands.js";

export class PowerController {
  readonly dryRun: boolean;
  private readonly runner: ProcessRunner;
  private readonly platform: string;
  private readonly logger: Logger | undefined;

  constructor(options: { runner: ProcessRunner; platform: string; dryRun: boolean; logger?: Logger }) {
    this.runner = options.runner;
    this.platform = options.platform;
    this.dryRun = options.dryRun;
    this.logger = options.logger;
  }

  async execute(action: PowerAction, options: { force?: boolean } = {}): Promise<ExecutionResult> {
    let spec;
    try {
      spec = createPowerCommand(action, this.platform, options);
    } catch (error) {
      const message = error instanceof Error ? error.message : "UNSUPPORTED_PLATFORM";
      return { status: "failed", exitCode: null, stdout: "", stderr: message };
    }
    if (this.dryRun) {
      this.logger?.info("power action (dry-run)", { action, description: spec.description });
      return { status: "dry_run", exitCode: null, stdout: spec.description, stderr: "" };
    }
    this.logger?.warn("power action executing", { action, file: spec.file });
    return this.runner.run(spec.file, spec.args, { windowsHide: true });
  }
}
