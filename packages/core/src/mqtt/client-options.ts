import type { IClientOptions } from "mqtt";
import type { AlexaDeviceCredentials } from "@remoterelay/shared";
import type { MqttRuntimeConfig } from "./config.js";

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** Plaintext transports carry the broker password in clear text: only allowed to a loopback broker (the mock cloud). */
function assertTransportAllowed(endpoint: string): void {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("INVALID_MQTT_ENDPOINT");
  }
  const protocol = url.protocol.toLowerCase();
  if (protocol === "mqtts:" || protocol === "wss:") {
    return;
  }
  if ((protocol === "mqtt:" || protocol === "ws:") && LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    return;
  }
  throw new Error("INSECURE_MQTT_ENDPOINT: plaintext MQTT is only allowed to a loopback broker");
}

/** Builds the connect URL and mqtt.js options for a set of device credentials. Throws on a non-loopback plaintext endpoint. */
export function buildMqttClientOptions(
  credentials: AlexaDeviceCredentials,
  config: MqttRuntimeConfig,
): { url: string; options: IClientOptions } {
  assertTransportAllowed(credentials.endpoint);
  const options: IClientOptions = {
    clientId: credentials.clientId,
    clean: true,
    keepalive: config.keepaliveSeconds,
    reconnectPeriod: config.reconnectPeriodMs,
    queueQoSZero: true,
  };

  if (/^mqtts:\/\//i.test(credentials.endpoint) || /^wss:\/\//i.test(credentials.endpoint)) {
    options.key = credentials.privateKeyPem;
    options.cert = credentials.certificatePem;
    if (credentials.caPem) {
      options.ca = credentials.caPem;
    }
    options.rejectUnauthorized = true;
  }

  if (credentials.username) {
    options.username = credentials.username;
  }
  if (credentials.password) {
    options.password = credentials.password;
  }

  return { url: credentials.endpoint, options };
}
