import { generateKeyPairSync, randomUUID } from "node:crypto";
import forge from "node-forge";
import {
  CLOUD_ROUTES,
  buildCloudPath,
  type AlexaCommandAck,
  type ProvisionFinalizeResponse,
} from "@remoterelay/shared";
import { startMockCloud, type MockCloudHandle, type MockCloudOptions } from "../src/index.js";

export async function startTestCloud(options: MockCloudOptions = {}): Promise<MockCloudHandle> {
  return startMockCloud({ host: "127.0.0.1", httpPort: 0, mqttPort: 0, ...options });
}

export interface ApiResponse {
  status: number;
  body: unknown;
}

export async function api(
  cloud: { httpUrl: string },
  method: string,
  path: string,
  options: { token?: string; body?: unknown; rawBody?: string } = {},
): Promise<ApiResponse> {
  const headers: Record<string, string> = {};
  if (options.token) headers["authorization"] = `Bearer ${options.token}`;
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
    headers["content-type"] = "application/json";
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers["content-type"] = "application/json";
  }
  const init: RequestInit = { method, headers };
  if (body !== undefined) init.body = body;
  const response = await fetch(`${cloud.httpUrl}${path}`, init);
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = text === "" ? null : (JSON.parse(text) as unknown);
  } catch {
    // keep raw text (HTML pages)
  }
  return { status: response.status, body: parsed };
}

export async function login(cloud: { httpUrl: string }, email: string, password: string): Promise<string> {
  const res = await api(cloud, "POST", CLOUD_ROUTES.authLogin, { body: { email, password } });
  if (res.status !== 200) throw new Error(`login failed: ${res.status}`);
  return (res.body as { accessToken: string }).accessToken;
}

export function field<T>(value: unknown, key: string): T {
  return (value as Record<string, T>)[key] as T;
}

export function makeCsr(commonName: string): { privateKeyPem: string; csrPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = forge.pki.publicKeyFromPem(publicKey);
  csr.setSubject([
    { name: "commonName", value: commonName },
    { name: "organizationName", value: "RemoteRelay" },
  ]);
  csr.sign(forge.pki.privateKeyFromPem(privateKey), forge.md.sha256.create());
  return { privateKeyPem: privateKey, csrPem: forge.pki.certificationRequestToPem(csr) };
}

/** Registers a device and runs the intent+finalize flow; returns the finalize response. */
export async function provisionDevice(
  cloud: { httpUrl: string },
  token: string,
  deviceId: string,
): Promise<ProvisionFinalizeResponse> {
  const created = await api(cloud, "PUT", buildCloudPath(CLOUD_ROUTES.device, { deviceId }), {
    token,
    body: { displayName: `PC ${deviceId}`, platform: "windows", macAddresses: ["aa:bb:cc:dd:ee:ff"] },
  });
  if (created.status >= 300) throw new Error(`device upsert failed: ${created.status}`);
  const intent = await api(cloud, "POST", buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionIntents, { deviceId }), {
    token,
    body: {
      normalizedMac: "AA:BB:CC:DD:EE:FF",
      hostFingerprint: "a".repeat(64),
      idempotencyKey: `idem-${randomUUID()}`,
      keyAlgorithm: "RSA_2048",
    },
  });
  if (intent.status >= 300) throw new Error(`intent failed: ${intent.status} ${JSON.stringify(intent.body)}`);
  const { intentId, nonce } = intent.body as { intentId: string; nonce: string };
  const { csrPem } = makeCsr(`RemoteRelay ${deviceId}`);
  const finalized = await api(
    cloud,
    "POST",
    buildCloudPath(CLOUD_ROUTES.deviceAlexaProvisionFinalize, { deviceId, intentId }),
    { token, body: { nonce, csrPem, idempotencyKey: `fin-${randomUUID()}`, proofOfPossessionSignature: null } },
  );
  if (finalized.status !== 200) throw new Error(`finalize failed: ${finalized.status} ${JSON.stringify(finalized.body)}`);
  return finalized.body as ProvisionFinalizeResponse;
}

export function sampleAck(overrides: Partial<AlexaCommandAck> & { commandId: string }): AlexaCommandAck {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    kind: "command_ack",
    action: "power.turn_off",
    deviceId: null,
    thingName: null,
    topic: null,
    receivedAt: now,
    completedAt: now,
    status: "SUCCEEDED",
    correlationToken: null,
    requestId: null,
    errorCode: null,
    errorMessage: null,
    result: { executionStatus: "dry_run", exitCode: null, stdout: "", stderr: "" },
    snapshot: null,
    rtcSession: null,
    powerState: null,
    ...overrides,
  };
}
