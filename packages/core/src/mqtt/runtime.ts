import { connect as mqttConnect, type IClientOptions, type MqttClient } from "mqtt";
import type { AlexaDeviceCredentials, Clock, Logger, MqttConnectionState } from "@remoterelay/shared";
import { errorMessage, silentLogger, systemClock, TypedEmitter } from "../util/index.js";
import { resolveMqttRuntimeConfig, type MqttRuntimeConfig } from "./config.js";
import { buildMqttClientOptions } from "./client-options.js";

export type MqttConnectFn = (url: string, options: IClientOptions) => MqttClient;

export interface MqttRuntimeEvents {
  state: { state: MqttConnectionState; error: string | null };
  message: { topic: string; payload: Uint8Array; receivedAt: string };
}

export interface MqttRuntimeOptions {
  credentials: AlexaDeviceCredentials;
  config?: MqttRuntimeConfig;
  connect?: MqttConnectFn;
  logger?: Logger;
  clock?: Clock;
}

export class MqttRuntime {
  private readonly credentials: AlexaDeviceCredentials;
  private readonly config: MqttRuntimeConfig;
  private readonly connectFn: MqttConnectFn;
  private readonly logger: Logger;
  private readonly clock: Clock;
  private readonly emitter = new TypedEmitter<MqttRuntimeEvents>();

  private client: MqttClient | null = null;
  private currentState: MqttConnectionState = "idle";
  private connectedAt: string | null = null;
  private errorText: string | null = null;
  private startPromise: Promise<void> | null = null;
  private stopped = false;

  constructor(options: MqttRuntimeOptions) {
    this.credentials = options.credentials;
    this.config = options.config ?? resolveMqttRuntimeConfig();
    this.connectFn = options.connect ?? ((url, opts) => mqttConnect(url, opts));
    this.logger = options.logger ?? silentLogger;
    this.clock = options.clock ?? systemClock;
  }

  get state(): MqttConnectionState {
    return this.currentState;
  }

  get lastConnectedAt(): string | null {
    return this.connectedAt;
  }

  get lastError(): string | null {
    return this.errorText;
  }

  on<K extends keyof MqttRuntimeEvents>(event: K, listener: (payload: MqttRuntimeEvents[K]) => void): () => void {
    return this.emitter.on(event, listener);
  }

  start(): Promise<void> {
    if (this.startPromise) {
      return this.startPromise;
    }
    this.stopped = false;
    const promise = this.doStart();
    this.startPromise = promise;
    promise.catch(() => {
      if (this.startPromise === promise) {
        this.startPromise = null;
      }
    });
    return promise;
  }

  private doStart(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const { url, options } = buildMqttClientOptions(this.credentials, this.config);
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const settle = (error: Error | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      };

      this.setState("connecting", null);

      let client: MqttClient;
      try {
        client = this.connectFn(url, options);
      } catch (error) {
        this.setState("error", errorMessage(error));
        settle(new Error(errorMessage(error)));
        return;
      }
      this.client = client;

      timer = setTimeout(() => {
        const message = "MQTT_READY_TIMEOUT";
        this.logger.warn("MQTT not ready before timeout");
        this.errorText = message;
        settle(new Error(message));
        void this.teardown();
        this.setState("error", message);
      }, this.config.readyTimeoutMs);

      client.on("connect", () => {
        if (this.stopped) {
          return;
        }
        client.subscribe(this.credentials.topics.command, { qos: 1 }, (error) => {
          if (this.stopped) {
            return;
          }
          if (error) {
            this.setState("error", errorMessage(error));
            settle(error);
            return;
          }
          this.connectedAt = this.clock.now().toISOString();
          this.setState("connected", null);
          settle(null);
        });
      });
      client.on("reconnect", () => {
        if (!this.stopped) {
          this.setState("reconnecting", this.errorText);
        }
      });
      client.on("offline", () => {
        if (!this.stopped) {
          this.setState("offline", this.errorText);
        }
      });
      client.on("close", () => {
        if (!this.stopped && this.currentState === "connected") {
          this.setState("offline", this.errorText);
        }
      });
      client.on("error", (error: Error) => {
        if (this.stopped) {
          return;
        }
        this.logger.warn("MQTT client error", { message: errorMessage(error) });
        this.setState("error", errorMessage(error));
      });
      client.on("message", (topic: string, payload: Uint8Array) => {
        if (topic !== this.credentials.topics.command) {
          return;
        }
        this.emitter.emit("message", {
          topic,
          payload: new Uint8Array(payload),
          receivedAt: this.clock.now().toISOString(),
        });
      });
    });
  }

  async stop(): Promise<void> {
    if (this.stopped && !this.client) {
      return;
    }
    this.stopped = true;
    this.startPromise = null;
    await this.teardown();
    this.setState("idle", null);
  }

  private async teardown(): Promise<void> {
    const client = this.client;
    this.client = null;
    if (!client) {
      return;
    }
    await new Promise<void>((resolve) => {
      try {
        client.end(false, {}, () => resolve());
      } catch {
        resolve();
      }
    });
  }

  publishJson(topic: string, payload: unknown): Promise<void> {
    const client = this.client;
    if (!client || this.currentState !== "connected") {
      return Promise.reject(new Error("MQTT_NOT_CONNECTED"));
    }
    return new Promise<void>((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          reject(new Error("MQTT_PUBLISH_TIMEOUT"));
        }
      }, this.config.publishTimeoutMs);
      try {
        client.publish(topic, JSON.stringify(payload), { qos: 1 }, (error) => {
          if (done) {
            return;
          }
          done = true;
          clearTimeout(timer);
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
      } catch (error) {
        done = true;
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(errorMessage(error)));
      }
    });
  }

  private setState(state: MqttConnectionState, error: string | null): void {
    this.currentState = state;
    if (state === "error" || error) {
      this.errorText = error ?? this.errorText;
    } else if (state === "connected") {
      this.errorText = null;
    }
    this.emitter.emit("state", { state, error: this.errorText });
  }
}
