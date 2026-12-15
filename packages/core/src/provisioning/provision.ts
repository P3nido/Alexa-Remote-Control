import { randomUUID } from "node:crypto";
import { AlexaDeviceCredentialsSchema } from "@remoterelay/shared";
import type { AlexaDeviceCredentials, ProvisionFinalizeResponse } from "@remoterelay/shared";
import { CloudApiError } from "./cloud-api-client.js";
import type { CloudApiClient } from "./cloud-api-client.js";
import { generateKeyAndCsr } from "./csr.js";
import { computeHostFingerprint, pickPrimaryMac } from "./fingerprint.js";

export function credentialsFromFinalizeResponse(
  response: ProvisionFinalizeResponse,
  privateKeyPem: string,
): AlexaDeviceCredentials {
  return AlexaDeviceCredentialsSchema.parse({
    schemaVersion: 1,
    deviceId: response.deviceId,
    thingName: response.iotCore.thingName,
    certificateId: response.iotCore.certificateId,
    certificateArn: response.certificate.certificateArn,
    policyName: response.iotCore.policyName,
    certificatePem: response.certificate.certificatePem,
    privateKeyPem,
    caPem: response.certificate.caPem,
    endpoint: response.mqtt.endpoint,
    clientId: response.mqtt.clientId,
    username: response.mqtt.username,
    password: response.mqtt.password,
    topics: response.mqtt.topics,
    attachedAt: response.iotCore.attachedAt,
    lastProvisionedAt: response.lastProvisionedAt,
  });
}

/** intent -> local key + CSR -> finalize. The private key is never part of any request. */
export async function provisionAlexaDevice(input: {
  api: CloudApiClient;
  deviceId: string;
  hostname: string;
  platform: string;
  macAddresses: readonly string[];
}): Promise<AlexaDeviceCredentials> {
  const mac = pickPrimaryMac(input.macAddresses);
  if (!mac) {
    throw new CloudApiError({
      message: "No usable local MAC address found",
      httpStatus: null,
      errorCode: "NO_LOCAL_MAC",
    });
  }
  const intent = await input.api.createProvisionIntent(input.deviceId, {
    normalizedMac: mac,
    hostFingerprint: computeHostFingerprint({
      hostname: input.hostname,
      platform: input.platform,
      cloudDeviceId: input.deviceId,
      macAddresses: input.macAddresses,
    }),
    idempotencyKey: `alexa-intent-${randomUUID()}`,
    keyAlgorithm: "RSA_2048",
  });
  const { privateKeyPem, csrPem } = generateKeyAndCsr({ hostname: input.hostname, platform: input.platform });
  const finalized = await input.api.finalizeProvisionIntent(input.deviceId, intent.intentId, {
    nonce: intent.nonce,
    csrPem,
    idempotencyKey: `alexa-finalize-${randomUUID()}`,
    proofOfPossessionSignature: null,
  });
  return credentialsFromFinalizeResponse(finalized, privateKeyPem);
}
