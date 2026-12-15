import { execFile } from "node:child_process";
import type { ExecutionResult, ProcessRunOptions, ProcessRunner } from "@remoterelay/shared";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BUFFER = 1024 * 1024;

/** Runs OS processes through execFile. Never throws; failures map to an ExecutionResult. */
export class NodeProcessRunner implements ProcessRunner {
  run(file: string, args: readonly string[], options: ProcessRunOptions = {}): Promise<ExecutionResult> {
    return new Promise<ExecutionResult>((resolve) => {
      try {
        const child = execFile(
          file,
          [...args],
          {
            timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
            windowsHide: options.windowsHide ?? true,
            maxBuffer: MAX_BUFFER,
            shell: options.shell === true,
            encoding: "utf8",
          },
          (error, stdout, stderr) => {
            const out = typeof stdout === "string" ? stdout : "";
            const err = typeof stderr === "string" ? stderr : "";
            if (!error) {
              resolve({ status: "completed", exitCode: 0, stdout: out, stderr: err });
              return;
            }
            const failure = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
            if (failure.killed === true && failure.signal) {
              resolve({ status: "timeout", exitCode: null, stdout: out, stderr: err });
              return;
            }
            const exitCode = typeof failure.code === "number" ? failure.code : null;
            resolve({
              status: "failed",
              exitCode,
              stdout: out,
              stderr: err.length > 0 ? err : failure.message,
            });
          },
        );
        if (child.stdin) {
          // Swallow EPIPE if the child exits before reading; the exit callback reports the failure.
          child.stdin.on("error", () => undefined);
          child.stdin.end(options.stdin ?? "");
        }
      } catch (error) {
        resolve({
          status: "failed",
          exitCode: null,
          stdout: "",
          stderr: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }
}

/** Test helper: records every call and returns a canned result without running anything. */
export function createRecordingProcessRunner(
  result: Partial<ExecutionResult> = {},
): ProcessRunner & { calls: Array<{ file: string; args: string[]; options?: ProcessRunOptions }> } {
  const calls: Array<{ file: string; args: string[]; options?: ProcessRunOptions }> = [];
  return {
    calls,
    run(file, args, options) {
      calls.push(options === undefined ? { file, args: [...args] } : { file, args: [...args], options });
      return Promise.resolve({
        status: "completed",
        exitCode: 0,
        stdout: "",
        stderr: "",
        ...result,
      });
    },
  };
}
