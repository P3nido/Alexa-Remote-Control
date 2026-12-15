import { pathToFileURL } from "node:url";
import { DEFAULTS, ENV_VARS, type EnvBag } from "@remoterelay/shared";
import { DEFAULT_SEED_USERS, startMockCloud } from "../index.js";
import { createConsoleLogger } from "../util.js";

const USAGE = `RemoteRelay mock cloud

Usage: tsx src/cli/server.ts [--help]

Environment:
  ${ENV_VARS.MOCK_HTTP_PORT}   HTTP port (default ${DEFAULTS.mockHttpPort})
  ${ENV_VARS.MOCK_MQTT_PORT}   MQTT broker port (default ${DEFAULTS.mockMqttPort})
  ${ENV_VARS.MOCK_DATA_FILE}   JSON persistence file (default: in-memory)
`;

function parsePort(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${value}`);
  }
  return port;
}

/** Entry point; returns the process exit code (the process keeps running while the servers listen). */
export async function runServer(argv: readonly string[], env: EnvBag): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return 0;
  }
  const handle = await startMockCloud({
    httpPort: parsePort(env[ENV_VARS.MOCK_HTTP_PORT], DEFAULTS.mockHttpPort),
    mqttPort: parsePort(env[ENV_VARS.MOCK_MQTT_PORT], DEFAULTS.mockMqttPort),
    dataFile: env[ENV_VARS.MOCK_DATA_FILE] ?? null,
    logger: createConsoleLogger("mock-cloud"),
  });
  console.log(`HTTP API : ${handle.httpUrl}`);
  console.log(`MQTT     : ${handle.mqttUrl}`);
  console.log("Seed users (local test values):");
  for (const user of DEFAULT_SEED_USERS) {
    console.log(`  ${user.email} / ${user.password}  (${user.plan})`);
  }
  const stop = (): void => {
    handle.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return -1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runServer(process.argv.slice(2), process.env).then(
    (code) => {
      if (code >= 0) {
        process.exitCode = code;
      }
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
