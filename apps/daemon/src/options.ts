import { resolveDataDir, resolvePowerDryRun, resolveServiceIpcEndpoint } from "@remoterelay/core";
import {
  DEFAULTS,
  ENV_VARS,
  type AlexaMappingOptions,
  type EnvBag,
  type Clock,
  type Logger,
  type ProcessRunner,
  type SecretProtector,
} from "@remoterelay/shared";
import type { MqttConnectFn } from "@remoterelay/core";

export interface ServiceHostOptions {
  dataDir: string;
  apiBaseUrl: string;
  platform?: string;
  env?: EnvBag;
  /** null = no IPC server (embedded / tests); default resolveServiceIpcEndpoint */
  ipcEndpoint?: string | null;
  /** null = disabled; 0 = ephemeral */
  haBridgePort?: number | null;
  /** default resolvePowerDryRun(env) */
  powerDryRun?: boolean;
  processRunner?: ProcessRunner;
  secretProtector?: SecretProtector;
  logger?: Logger;
  clock?: Clock;
  hostname?: string;
  macAddresses?: string[];
  mqttConnect?: MqttConnectFn;
  fetchImpl?: typeof fetch;
  alexaMapping?: AlexaMappingOptions;
  serviceVersion?: string;
  /** null = sensor polling disabled (tests); default 60 */
  sensorPollSeconds?: number | null;
  /** default 15 minutes */
  licenseRefreshMs?: number;
}

function parsePort(value: string | undefined): number | null {
  if (value === undefined || value.trim() === "") {
    return null;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : null;
}

/** Resolves daemon options from an environment bag; never reads process.env itself. */
export function resolveServiceHostOptionsFromEnv(env: EnvBag, platform: string): ServiceHostOptions {
  const apiBaseUrl = env[ENV_VARS.API_BASE_URL]?.trim() || DEFAULTS.apiBaseUrl;
  return {
    dataDir: resolveDataDir({ env, platform, role: "service" }),
    apiBaseUrl,
    platform,
    env,
    ipcEndpoint: resolveServiceIpcEndpoint(platform, env),
    haBridgePort: parsePort(env[ENV_VARS.HA_BRIDGE_PORT]) ?? DEFAULTS.haBridgePort,
    powerDryRun: resolvePowerDryRun(env),
  };
}

/** Printable (secret-free) view of resolved options for `--print-config`. */
export function describeServiceHostOptions(options: ServiceHostOptions): Record<string, string | number | boolean | null> {
  const env = options.env ?? {};
  return {
    dataDir: options.dataDir,
    apiBaseUrl: options.apiBaseUrl,
    platform: options.platform ?? null,
    ipcEndpoint: options.ipcEndpoint ?? null,
    haBridgePort: options.haBridgePort ?? null,
    powerDryRun: options.powerDryRun ?? true,
    secretBackend: env[ENV_VARS.SECRET_BACKEND] ?? "default",
    logLevel: env[ENV_VARS.LOG_LEVEL] ?? "info",
  };
}
