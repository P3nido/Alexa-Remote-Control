import { clampInteger, ENV_VARS, MQTT_RUNTIME_LIMITS, type EnvBag } from "@remoterelay/shared";

export interface MqttRuntimeConfig {
  keepaliveSeconds: number;
  reconnectPeriodMs: number;
  publishTimeoutMs: number;
  readyTimeoutMs: number;
}

const READY_TIMEOUT_MS = 15_000;

/** Reads the MQTT tuning knobs from env, clamping each to its documented range. */
export function resolveMqttRuntimeConfig(env: EnvBag = {}): MqttRuntimeConfig {
  const { keepaliveSeconds, reconnectPeriodMs, publishTimeoutMs } = MQTT_RUNTIME_LIMITS;
  return {
    keepaliveSeconds: clampInteger(
      env[ENV_VARS.MQTT_KEEPALIVE_SECONDS],
      keepaliveSeconds.default,
      keepaliveSeconds.min,
      keepaliveSeconds.max,
    ),
    reconnectPeriodMs: clampInteger(
      env[ENV_VARS.MQTT_RECONNECT_PERIOD_MS],
      reconnectPeriodMs.default,
      reconnectPeriodMs.min,
      reconnectPeriodMs.max,
    ),
    publishTimeoutMs: clampInteger(
      env[ENV_VARS.MQTT_PUBLISH_TIMEOUT_MS],
      publishTimeoutMs.default,
      publishTimeoutMs.min,
      publishTimeoutMs.max,
    ),
    readyTimeoutMs: READY_TIMEOUT_MS,
  };
}
