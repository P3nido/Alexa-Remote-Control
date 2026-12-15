import dgram from "node:dgram";
import { normalizeMacAddress } from "@remoterelay/shared";

/** 6 x 0xFF followed by the MAC repeated 16 times (102 bytes). Throws on an invalid MAC. */
export function buildMagicPacket(mac: string): Uint8Array {
  const normalized = normalizeMacAddress(mac);
  if (!normalized) {
    throw new Error("INVALID_MAC_ADDRESS");
  }
  const bytes = normalized.split(":").map((part) => Number.parseInt(part, 16));
  const packet = new Uint8Array(6 + 16 * 6);
  packet.fill(0xff, 0, 6);
  for (let rep = 0; rep < 16; rep += 1) {
    packet.set(bytes, 6 + rep * 6);
  }
  return packet;
}

/** Broadcasts a magic packet (default 255.255.255.255:9). For use by a device other than the target. */
export async function sendWakeOnLan(
  mac: string,
  options: { address?: string; port?: number; createSocket?: typeof dgram.createSocket } = {},
): Promise<void> {
  const packet = buildMagicPacket(mac);
  const address = options.address ?? "255.255.255.255";
  const port = options.port ?? 9;
  const createSocket = options.createSocket ?? dgram.createSocket;
  const socket = createSocket("udp4");
  await new Promise<void>((resolve, reject) => {
    const finish = (error: Error | null): void => {
      try {
        socket.close();
      } catch {
        // already closed
      }
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    socket.once("error", (error: Error) => finish(error));
    socket.bind(() => {
      try {
        socket.setBroadcast(true);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      socket.send(packet, port, address, (error) => finish(error ?? null));
    });
  });
}
