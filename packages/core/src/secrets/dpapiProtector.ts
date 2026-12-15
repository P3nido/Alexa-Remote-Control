import type { ProcessRunner, SecretProtector } from "@remoterelay/shared";

export type DpapiScope = "CurrentUser" | "LocalMachine";

const SCRIPT_PREAMBLE = "Add-Type -AssemblyName System.Security; ";

/** Windows DPAPI through PowerShell's ProtectedData. Base64 goes in and out as text. */
export class DpapiSecretProtector implements SecretProtector {
  readonly kind = "dpapi" as const;
  private readonly runner: ProcessRunner;
  private readonly scope: DpapiScope;
  private readonly platform: string;

  constructor(options: { runner: ProcessRunner; scope?: DpapiScope; platform?: string }) {
    this.runner = options.runner;
    this.scope = options.scope ?? "CurrentUser";
    this.platform = options.platform ?? process.platform;
  }

  async isAvailable(): Promise<boolean> {
    return this.platform === "win32";
  }

  protect(plain: Uint8Array): Promise<Uint8Array> {
    return this.invoke("Protect", plain);
  }

  unprotect(cipher: Uint8Array): Promise<Uint8Array> {
    return this.invoke("Unprotect", cipher);
  }

  private async invoke(method: "Protect" | "Unprotect", input: Uint8Array): Promise<Uint8Array> {
    if (this.platform !== "win32") {
      throw new Error("DPAPI_UNAVAILABLE");
    }
    // The payload (plaintext secret or ciphertext) travels as base64 over stdin, never on the
    // command line, so it is not visible in process listings. The script itself is constant.
    const inputB64 = Buffer.from(input).toString("base64");
    const script =
      `${SCRIPT_PREAMBLE}$in = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); ` +
      `$out = [Security.Cryptography.ProtectedData]::${method}($in, $null, ` +
      `[Security.Cryptography.DataProtectionScope]::${this.scope}); ` +
      "[Console]::Out.Write([Convert]::ToBase64String($out))";
    const result = await this.runner.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      timeoutMs: 20_000,
      windowsHide: true,
      stdin: inputB64,
    });
    if (result.status !== "completed" || result.exitCode !== 0) {
      throw new Error(`DPAPI_${method.toUpperCase()}_FAILED`);
    }
    const out = result.stdout.trim();
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(out)) {
      throw new Error(`DPAPI_${method.toUpperCase()}_BAD_OUTPUT`);
    }
    return new Uint8Array(Buffer.from(out, "base64"));
  }
}
