import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import {
  ALEXA_ACTIONS,
  AlexaCommandAckSchema,
  CLOUD_ROUTES,
  DEFAULTS,
  DevPublishCommandResponseSchema,
  ENV_VARS,
  TokenResponseSchema,
  buildCloudPath,
  type AlexaCommandAck,
  type DevPublishCommandRequest,
  type EnvBag,
} from "@remoterelay/shared";
import { z } from "zod";

const USAGE = `Send a simulated Alexa command to a provisioned device and print the ack.

Usage: tsx src/cli/send-command.ts --device <id> --action <action> [options]

  --device <id>      cloud device id (required)
  --action <action>  one of: ${ALEXA_ACTIONS.join(", ")}
  --key <keyId>      remote.key
  --shortcut <id>    shortcut.run
  --source <n>       source.select
  --camera <id>      camera.* (cameraId)
  --enabled <bool>   camera.capture.set (true|false)
  --api <url>        API base url (default: ${ENV_VARS.API_BASE_URL} or ${DEFAULTS.apiBaseUrl})
  --email <email>    login (default ${DEFAULTS.mockSeedUserEmail})
  --password <pw>    password (default: the seed password)
  --timeout <sec>    seconds to wait for the ack (default 15)
  --help             show this help

Exit code 0 when the ack status is SUCCEEDED, 1 otherwise.`;

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const defaultIo: CliIo = {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

const AckListSchema = z.object({ acks: z.array(AlexaCommandAckSchema) });

class CliError extends Error {}

async function requestJson(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<unknown> {
  const response = await fetchImpl(url, init);
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text === "" ? null : (JSON.parse(text) as unknown);
  } catch {
    body = text;
  }
  if (!response.ok) {
    const message = typeof body === "object" && body !== null && "message" in body ? String(body.message) : text;
    throw new CliError(`HTTP ${response.status} from ${new URL(url).pathname}: ${message}`);
  }
  return body;
}

export function buildCommand(values: {
  action: string;
  key?: string | undefined;
  shortcut?: string | undefined;
  source?: string | undefined;
  camera?: string | undefined;
  enabled?: string | undefined;
}): DevPublishCommandRequest {
  const command: DevPublishCommandRequest = { action: values.action, requestedBy: "dev-cli" };
  if (values.key !== undefined) command.keyId = values.key;
  if (values.shortcut !== undefined) command.shortcutId = values.shortcut;
  if (values.source !== undefined) command.sourceId = Number(values.source);
  const payload: Record<string, unknown> = {};
  if (values.camera !== undefined) payload["cameraId"] = values.camera;
  if (values.enabled !== undefined) payload["enabled"] = values.enabled === "true";
  if (Object.keys(payload).length > 0) command.payload = payload;
  return command;
}

/** Runs the CLI; resolves with the process exit code. */
export async function runSendCommand(argv: readonly string[], env: EnvBag, io: CliIo = defaultIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: {
        device: { type: "string" },
        action: { type: "string" },
        key: { type: "string" },
        shortcut: { type: "string" },
        source: { type: "string" },
        camera: { type: "string" },
        enabled: { type: "string" },
        api: { type: "string" },
        email: { type: "string" },
        password: { type: "string" },
        timeout: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: false,
    });
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    io.err(USAGE);
    return 2;
  }
  const values = parsed.values;
  if (values.help) {
    io.out(USAGE);
    return 0;
  }
  if (!values.device || !values.action) {
    io.err("--device and --action are required");
    io.err(USAGE);
    return 2;
  }
  const timeoutSeconds = Number(values.timeout ?? "15");
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
    io.err("--timeout must be a positive number of seconds");
    return 2;
  }
  if (values.source !== undefined && !/^[1-9]\d*$/.test(values.source)) {
    io.err("--source must be a positive integer");
    return 2;
  }

  const fetchImpl = io.fetchImpl ?? fetch;
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const api = (values.api ?? env[ENV_VARS.API_BASE_URL] ?? DEFAULTS.apiBaseUrl).replace(/\/+$/, "");
  const jsonHeaders = { "content-type": "application/json" };

  try {
    const login = TokenResponseSchema.parse(
      await requestJson(fetchImpl, `${api}${CLOUD_ROUTES.authLogin}`, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({
          email: values.email ?? DEFAULTS.mockSeedUserEmail,
          password: values.password ?? DEFAULTS.mockSeedUserPassword,
        }),
      }),
    );
    const auth = { ...jsonHeaders, authorization: `Bearer ${login.accessToken}` };
    const published = DevPublishCommandResponseSchema.parse(
      await requestJson(fetchImpl, `${api}${buildCloudPath(CLOUD_ROUTES.devPublishCommand, { deviceId: values.device })}`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify(buildCommand({ ...values, action: values.action })),
      }),
    );

    const deadline = Date.now() + timeoutSeconds * 1000;
    const ackUrl = `${api}${buildCloudPath(CLOUD_ROUTES.devListAcks, { deviceId: values.device })}?commandId=${encodeURIComponent(published.commandId)}`;
    let ack: AlexaCommandAck | undefined;
    while (!ack && Date.now() < deadline) {
      const list = AckListSchema.parse(await requestJson(fetchImpl, ackUrl, { method: "GET", headers: auth }));
      ack = list.acks[0];
      if (!ack) {
        await sleep(250);
      }
    }
    if (!ack) {
      io.err(`Timed out waiting for the ack of ${published.commandId}`);
      return 1;
    }
    io.out(JSON.stringify(ack, null, 2));
    return ack.status === "SUCCEEDED" ? 0 : 1;
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSendCommand(process.argv.slice(2), process.env).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
