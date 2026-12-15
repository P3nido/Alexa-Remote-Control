import { createRequire } from "node:module";
import { createServer, type Server, type Socket } from "node:net";
import type { AuthenticateError, Client } from "aedes";
import type { Logger } from "@remoterelay/shared";
import { safeEqual, silentLogger, topicsForThing } from "./util.js";

type AedesFactory = typeof import("aedes").createBroker;
type AedesBroker = ReturnType<AedesFactory>;

/** aedes is CommonJS (`module.exports = Aedes`); load it through require so it works under tsx/vitest/node. */
const nodeRequire = createRequire(import.meta.url);

function createAedes(): AedesBroker {
  const factory = nodeRequire("aedes") as AedesFactory;
  return factory();
}

export interface BrokerDevice {
  deviceId: string;
  thingName: string;
  clientId: string;
  username: string;
  password: string;
}

export interface DeviceMessage {
  deviceId: string;
  thingName: string;
  kind: "ack" | "telemetry";
  topic: string;
  payload: Buffer;
}

export interface MockBrokerOptions {
  host: string;
  port: number;
  /** Resolves a provisioned device by MQTT client id. */
  lookupDevice: (clientId: string) => BrokerDevice | null;
  onDeviceMessage: (message: DeviceMessage) => void;
  logger?: Logger;
}

const MAX_PUBLISH_BYTES = 512 * 1024;
/** MQTT 3.1.1 CONNACK return code 4 */
const BAD_USERNAME_OR_PASSWORD = 4;

function authError(message: string): AuthenticateError {
  return Object.assign(new Error(message), { returnCode: BAD_USERNAME_OR_PASSWORD as AuthenticateError["returnCode"] });
}

/** Embedded aedes broker over plain TCP with per-device ACLs. */
export class MockBroker {
  private readonly options: MockBrokerOptions;
  private readonly logger: Logger;
  private readonly aedes: AedesBroker;
  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  private readonly clients = new Map<string, Client>();
  private listeningPort = 0;

  constructor(options: MockBrokerOptions) {
    this.options = options;
    this.logger = options.logger ?? silentLogger;
    this.aedes = createAedes();
    this.server = createServer((socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
      socket.on("error", () => undefined);
      this.aedes.handle(socket);
    });
    this.installHooks();
  }

  private installHooks(): void {
    const { aedes } = this;

    aedes.authenticate = (client, username, password, done) => {
      const device = this.options.lookupDevice(client.id);
      const suppliedPassword = password ? password.toString("utf8") : "";
      const ok =
        device !== null &&
        username !== undefined &&
        safeEqual(username, device.username) &&
        safeEqual(suppliedPassword, device.password);
      if (!ok) {
        this.logger.warn("broker: connection refused", { clientId: client.id });
        done(authError("bad credentials"), false);
        return;
      }
      done(null, true);
    };

    aedes.authorizeSubscribe = (client, subscription, callback) => {
      const device = this.options.lookupDevice(client.id);
      if (device && subscription.topic === topicsForThing(device.thingName).command) {
        callback(null, subscription);
        return;
      }
      // (null, null) makes aedes answer the SUBSCRIBE with the failure code 0x80 and keep the connection
      this.logger.warn("broker: subscription denied", { clientId: client.id, topic: subscription.topic });
      callback(null, null);
    };

    aedes.authorizePublish = (client, packet, callback) => {
      if (client === null) {
        callback(null); // in-process publish by the mock cloud itself
        return;
      }
      const device = this.options.lookupDevice(client.id);
      const topics = device ? topicsForThing(device.thingName) : null;
      const allowed = topics !== null && (packet.topic === topics.ack || packet.topic === topics.telemetry);
      if (!allowed || packet.payload.length > MAX_PUBLISH_BYTES) {
        this.logger.warn("broker: publish denied", { clientId: client.id, topic: packet.topic });
        callback(new Error("publish not authorized"));
        return;
      }
      callback(null);
    };

    aedes.on("clientReady", (client) => {
      this.clients.set(client.id, client);
    });
    aedes.on("clientDisconnect", (client) => {
      if (this.clients.get(client.id) === client) {
        this.clients.delete(client.id);
      }
    });
    aedes.on("publish", (packet, client) => {
      if (client === null) {
        return;
      }
      const device = this.options.lookupDevice(client.id);
      if (!device) {
        return;
      }
      const topics = topicsForThing(device.thingName);
      const kind = packet.topic === topics.ack ? "ack" : packet.topic === topics.telemetry ? "telemetry" : null;
      if (kind === null) {
        return;
      }
      const payload = Buffer.isBuffer(packet.payload) ? packet.payload : Buffer.from(String(packet.payload));
      this.options.onDeviceMessage({
        deviceId: device.deviceId,
        thingName: device.thingName,
        kind,
        topic: packet.topic,
        payload,
      });
    });
  }

  get port(): number {
    return this.listeningPort;
  }

  start(): Promise<{ port: number }> {
    return new Promise((resolve, reject) => {
      const onError = (error: Error): void => reject(error);
      this.server.once("error", onError);
      this.server.listen(this.options.port, this.options.host, () => {
        this.server.off("error", onError);
        const address = this.server.address();
        this.listeningPort = typeof address === "object" && address ? address.port : this.options.port;
        resolve({ port: this.listeningPort });
      });
    });
  }

  /** Publishes a message from the broker itself (QoS 1 by default). */
  publish(topic: string, payload: Buffer | string, qos: 0 | 1 | 2 = 1): Promise<void> {
    return new Promise((resolve, reject) => {
      this.aedes.publish(
        { cmd: "publish", qos, topic, payload: Buffer.isBuffer(payload) ? payload : Buffer.from(payload), retain: false, dup: false },
        (error) => (error ? reject(error) : resolve()),
      );
    });
  }

  disconnectClient(clientId: string): void {
    this.clients.get(clientId)?.close();
  }

  async stop(): Promise<void> {
    const serverClosed = new Promise<void>((resolve) => {
      if (!this.server.listening) {
        resolve();
        return;
      }
      this.server.close(() => resolve());
    });
    await new Promise<void>((resolve) => this.aedes.close(() => resolve()));
    for (const socket of this.sockets) {
      socket.destroy();
    }
    await serverClosed;
  }
}
