import { createHash } from "node:crypto";
import os from "node:os";
import { normalizeMacAddress } from "@remoterelay/shared";

export interface HostFingerprintInput {
  hostname: string;
  platform: string;
  cloudDeviceId: string;
  macAddresses: readonly string[];
}

/** Stable sha256 hex digest identifying this host for a given cloud device. */
export function computeHostFingerprint(input: HostFingerprintInput): string {
  const macs = [
    ...new Set(
      input.macAddresses
        .map((mac) => normalizeMacAddress(mac))
        .filter((mac): mac is string => mac !== null),
    ),
  ].sort();
  const material = JSON.stringify({
    h: input.hostname.toLowerCase(),
    p: input.platform,
    d: input.cloudDeviceId,
    m: macs,
  });
  return createHash("sha256").update(material).digest("hex");
}

/** Non-internal, normalized, de-duplicated MAC addresses of the local interfaces. */
export function listLocalMacAddresses(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const name of Object.keys(interfaces).sort()) {
    for (const info of interfaces[name] ?? []) {
      if (info.internal) {
        continue;
      }
      const mac = normalizeMacAddress(info.mac);
      if (mac && !seen.has(mac)) {
        seen.add(mac);
        result.push(mac);
      }
    }
  }
  return result;
}

/** First normalized MAC (input order is preserved: callers list the preferred interface first). */
export function pickPrimaryMac(macs: readonly string[]): string | null {
  for (const candidate of macs) {
    const mac = normalizeMacAddress(candidate);
    if (mac) {
      return mac;
    }
  }
  return null;
}
