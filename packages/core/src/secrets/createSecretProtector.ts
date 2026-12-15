import path from "node:path";
import {
  ENV_VARS,
  SECRET_BACKENDS,
  type EnvBag,
  type ProcessRunner,
  type SecretBackend,
  type SecretProtector,
} from "@remoterelay/shared";
import { DpapiSecretProtector } from "./dpapiProtector.js";
import { FileKeySecretProtector } from "./fileKeyProtector.js";
import { PlaintextTestProtector } from "./plaintextTestProtector.js";

export interface CreateSecretProtectorOptions {
  backend?: SecretBackend;
  env?: EnvBag;
  platform: string;
  dataDir: string;
  runner: ProcessRunner;
}

function isBackend(value: string): value is SecretBackend {
  return (SECRET_BACKENDS as readonly string[]).includes(value);
}

/** explicit backend > REMOTERELAY_SECRET_BACKEND > (win32 ? dpapi : file). */
export function createSecretProtector(options: CreateSecretProtectorOptions): SecretProtector {
  let backend: SecretBackend | undefined = options.backend;
  if (!backend) {
    const fromEnv = options.env?.[ENV_VARS.SECRET_BACKEND]?.trim().toLowerCase();
    if (fromEnv) {
      if (!isBackend(fromEnv)) {
        throw new Error(`UNKNOWN_SECRET_BACKEND: ${fromEnv}`);
      }
      backend = fromEnv;
    }
  }
  backend ??= options.platform === "win32" ? "dpapi" : "file";

  switch (backend) {
    case "dpapi":
      return new DpapiSecretProtector({ runner: options.runner, platform: options.platform });
    case "file":
      return new FileKeySecretProtector({ keyFilePath: path.join(options.dataDir, "secret.key") });
    case "plaintext_test":
      return new PlaintextTestProtector();
    case "safe_storage":
      throw new Error("SAFE_STORAGE_PROVIDED_BY_DESKTOP_MAIN");
  }
}
