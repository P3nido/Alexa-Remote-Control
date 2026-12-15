import { createHash } from "node:crypto";
import forge from "node-forge";
import { describe, expect, it } from "vitest";
import { AlexaDeviceCredentialsSchema } from "@remoterelay/shared";
import type { DeviceStartResponse, TokenResponse } from "@remoterelay/shared";
import {
  CloudApiClient,
  CloudApiError,
  computeHostFingerprint,
  generateKeyAndCsr,
  isTokenExpiring,
  listLocalMacAddresses,
  pickPrimaryMac,
  provisionAlexaDevice,
  tokensFromResponse,
  waitForDeviceLogin,
} from "./index.js";

const TOKEN: TokenResponse = {
  accessToken: "acc",
  refreshToken: "ref",
  idToken: "idt",
  tokenType: "Bearer",
  expiresIn: 3600,
  scope: "openid",
  userEmail: "demo@remoterelay.test",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

interface Recorded {
  url: string;
  method: string;
  headers: Headers;
  body: string | null;
}

function stubFetch(handler: (req: Recorded) => Response | Promise<Response>): {
  fetchImpl: typeof fetch;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const req: Recorded = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : null,
    };
    calls.push(req);
    return handler(req);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("fingerprint and MACs", () => {
  const base = { hostname: "PC-One", platform: "win32", cloudDeviceId: "dev-1", macAddresses: ["aa-bb-cc-dd-ee-01", "AA:BB:CC:DD:EE:02"] };

  it("is 64 lowercase hex and matches the documented material", () => {
    const fp = computeHostFingerprint(base);
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
    const expected = createHash("sha256")
      .update(JSON.stringify({ h: "pc-one", p: "win32", d: "dev-1", m: ["AA:BB:CC:DD:EE:01", "AA:BB:CC:DD:EE:02"] }))
      .digest("hex");
    expect(fp).toBe(expected);
  });

  it("is stable across MAC order, case and separators", () => {
    const shuffled = computeHostFingerprint({ ...base, macAddresses: ["aabb.ccdd.ee02".replace(/\./g, ""), "AA:BB:CC:DD:EE:01"] });
    expect(shuffled).toBe(computeHostFingerprint(base));
  });

  it("changes with hostname or device id", () => {
    const fp = computeHostFingerprint(base);
    expect(computeHostFingerprint({ ...base, hostname: "other" })).not.toBe(fp);
    expect(computeHostFingerprint({ ...base, cloudDeviceId: "dev-2" })).not.toBe(fp);
  });

  it("lists non-internal normalized unique MACs", () => {
    const macs = listLocalMacAddresses({
      lo: [{ address: "127.0.0.1", netmask: "", family: "IPv4", mac: "00:00:00:00:00:00", internal: true, cidr: null }],
      eth0: [
        { address: "10.0.0.2", netmask: "", family: "IPv4", mac: "aa:bb:cc:dd:ee:ff", internal: false, cidr: null },
        { address: "fe80::1", netmask: "", family: "IPv6", mac: "aa:bb:cc:dd:ee:ff", internal: false, cidr: null, scopeid: 0 },
      ],
      bad: [{ address: "1.1.1.1", netmask: "", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: null }],
    });
    expect(macs).toEqual(["AA:BB:CC:DD:EE:FF"]);
  });

  it("picks the first valid MAC", () => {
    expect(pickPrimaryMac(["junk", "aa-bb-cc-dd-ee-ff"])).toBe("AA:BB:CC:DD:EE:FF");
    expect(pickPrimaryMac([])).toBeNull();
  });
});

describe("generateKeyAndCsr", () => {
  it("builds a verifiable SHA-256 CSR with the expected subject and matching key", () => {
    const { privateKeyPem, csrPem } = generateKeyAndCsr({ hostname: "box", platform: "win32" });
    const csr = forge.pki.certificationRequestFromPem(csrPem);
    expect(csr.verify()).toBe(true);
    expect(csr.subject.getField("CN")?.value).toBe("RemoteRelay box");
    expect(csr.subject.getField("O")?.value).toBe("RemoteRelay");
    expect(csr.subject.getField("OU")?.value).toBe("win32");
    expect(forge.pki.oids[csr.signatureOid ?? ""]).toBe("sha256WithRSAEncryption");
    const priv = forge.pki.privateKeyFromPem(privateKeyPem);
    const pub = csr.publicKey as forge.pki.rsa.PublicKey;
    expect(pub.n.toString(16)).toBe(priv.n.toString(16));
    expect(pub.n.bitLength()).toBe(2048);
  });
});

describe("CloudApiClient", () => {
  it("sends bearer on protected routes only", async () => {
    const { fetchImpl, calls } = stubFetch((req) =>
      req.url.includes("/auth/") ? json(200, TOKEN) : json(200, { devices: [] }),
    );
    const api = new CloudApiClient({ baseUrl: "http://x.test/", fetchImpl, getAccessToken: async () => "tok" });
    await api.loginWithPassword({ email: "a@b.test", password: "p" });
    await api.refresh("r");
    await api.listDevices();
    expect(calls[0]?.url).toBe("http://x.test/v1/auth/login");
    expect(calls[0]?.headers.get("authorization")).toBeNull();
    expect(calls[1]?.headers.get("authorization")).toBeNull();
    expect(calls[2]?.headers.get("authorization")).toBe("Bearer tok");
  });

  it("maps HTTP errors", async () => {
    const { fetchImpl } = stubFetch((req) =>
      req.url.endsWith("/profile") ? json(403, { error: "PLAN_REQUIRED", message: "Upgrade" }) : json(500, {}),
    );
    const api = new CloudApiClient({ baseUrl: "http://x.test", fetchImpl });
    const first = await api.getProfile().catch((e: unknown) => e);
    expect(first).toBeInstanceOf(CloudApiError);
    expect(first).toMatchObject({ message: "Upgrade", errorCode: "PLAN_REQUIRED", httpStatus: 403 });
    const second = await api.getLicense().catch((e: unknown) => e);
    expect(second).toMatchObject({ message: "HTTP 500", errorCode: "HTTP_500", httpStatus: 500 });
  });

  it("maps network failures, timeouts and schema mismatches", async () => {
    const net = new CloudApiClient({
      baseUrl: "http://x.test",
      fetchImpl: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    await expect(net.getLicense()).rejects.toMatchObject({ errorCode: "NETWORK_ERROR", httpStatus: null });

    const slow = new CloudApiClient({
      baseUrl: "http://x.test",
      timeoutMs: 20,
      fetchImpl: ((_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        })) as typeof fetch,
    });
    await expect(slow.getLicense()).rejects.toMatchObject({ errorCode: "TIMEOUT" });

    const bad = new CloudApiClient({ baseUrl: "http://x.test", fetchImpl: stubFetch(() => json(200, { nope: 1 })).fetchImpl });
    await expect(bad.getLicense()).rejects.toMatchObject({ errorCode: "INVALID_RESPONSE" });
  });

  it("maps pending device tokens and passes ok tokens", async () => {
    let mode = "authorization_pending";
    const { fetchImpl } = stubFetch(() => (mode === "ok" ? json(200, TOKEN) : json(400, { error: mode })));
    const api = new CloudApiClient({ baseUrl: "http://x.test", fetchImpl });
    expect(await api.pollDeviceToken("dc")).toEqual({ status: "pending", reason: "authorization_pending" });
    mode = "slow_down";
    expect(await api.pollDeviceToken("dc")).toEqual({ status: "pending", reason: "slow_down" });
    mode = "ok";
    expect(await api.pollDeviceToken("dc")).toEqual({ status: "ok", tokens: TOKEN });
    mode = "invalid_request";
    await expect(api.pollDeviceToken("dc")).rejects.toMatchObject({ errorCode: "invalid_request" });
  });

  it("handles empty delete responses and ack queries", async () => {
    const { fetchImpl, calls } = stubFetch((req) =>
      req.method === "DELETE" ? new Response(null, { status: 204 }) : json(200, { acks: [] }),
    );
    const api = new CloudApiClient({ baseUrl: "http://x.test", fetchImpl });
    await api.deleteDevice("a b");
    expect(calls[0]?.url).toBe("http://x.test/v1/devices/a%20b");
    expect(await api.devListAcks("d1", "c1")).toEqual([]);
    expect(calls[1]?.url).toBe("http://x.test/v1/dev/devices/d1/acks?commandId=c1");
  });
});

describe("waitForDeviceLogin", () => {
  const start: DeviceStartResponse = {
    deviceCode: "dc",
    userCode: "UC",
    verificationUri: "u",
    verificationUriComplete: "uc",
    expiresIn: 60,
    interval: 2,
  };

  it("honours interval and slow_down", async () => {
    const replies = ["authorization_pending", "slow_down", "ok"];
    const { fetchImpl } = stubFetch(() => {
      const next = replies.shift();
      return next === "ok" ? json(200, TOKEN) : json(400, { error: next });
    });
    const api = new CloudApiClient({ baseUrl: "http://x.test", fetchImpl });
    const sleeps: number[] = [];
    const tokens = await waitForDeviceLogin(api, start, { sleep: async (ms) => void sleeps.push(ms) });
    expect(tokens.accessToken).toBe("acc");
    expect(sleeps).toEqual([2000, 7000]);
  });

  it("aborts and reports denial/expiry", async () => {
    const { fetchImpl } = stubFetch(() => json(400, { error: "authorization_pending" }));
    const api = new CloudApiClient({ baseUrl: "http://x.test", fetchImpl });
    const controller = new AbortController();
    await expect(
      waitForDeviceLogin(api, start, { signal: controller.signal, sleep: async () => controller.abort() }),
    ).rejects.toMatchObject({ errorCode: "ABORTED" });

    const denied = new CloudApiClient({ baseUrl: "http://x.test", fetchImpl: stubFetch(() => json(400, { error: "access_denied" })).fetchImpl });
    await expect(waitForDeviceLogin(denied, start, { sleep: async () => undefined })).rejects.toMatchObject({ errorCode: "access_denied" });

    await expect(waitForDeviceLogin(api, { ...start, expiresIn: 4 }, { sleep: async () => undefined })).rejects.toMatchObject({
      errorCode: "expired_token",
    });
  });
});

describe("token helpers", () => {
  it("converts and detects expiry", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    const tokens = tokensFromResponse(TOKEN, now);
    expect(tokens.expiresAt).toBe("2026-01-01T01:00:00.000Z");
    expect(isTokenExpiring(tokens, now.getTime())).toBe(false);
    expect(isTokenExpiring(tokens, now.getTime() + 3_560_000)).toBe(true);
    expect(isTokenExpiring(tokens, now.getTime() + 3_560_000, 0)).toBe(false);
    expect(isTokenExpiring({ ...tokens, expiresAt: "garbage" })).toBe(true);
  });
});

describe("provisionAlexaDevice", () => {
  function makeCa(): { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey } {
    const keys = forge.pki.rsa.generateKeyPair(1024);
    const cert = forge.pki.createCertificate();
    cert.publicKey = keys.publicKey;
    cert.serialNumber = "01";
    cert.validity.notBefore = new Date(Date.now() - 1000);
    cert.validity.notAfter = new Date(Date.now() + 86_400_000);
    const attrs = [{ name: "commonName", value: "Mock CA" }];
    cert.setSubject(attrs);
    cert.setIssuer(attrs);
    cert.sign(keys.privateKey, forge.md.sha256.create());
    return { cert, key: keys.privateKey };
  }

  it("runs intent, CSR and finalize without sending the private key", async () => {
    const ca = makeCa();
    const topics = { command: "rr/v1/devices/t/command", ack: "rr/v1/devices/t/ack", telemetry: "rr/v1/devices/t/telemetry" };
    const { fetchImpl, calls } = stubFetch((req) => {
      if (req.url.endsWith("/provision-intents")) {
        return json(200, { intentId: "int-1", nonce: "n0nce", expiresAt: "2030-01-01T00:00:00.000Z" });
      }
      const body = JSON.parse(req.body ?? "{}") as { csrPem: string; nonce: string };
      const csr = forge.pki.certificationRequestFromPem(body.csrPem);
      const cert = forge.pki.createCertificate();
      cert.publicKey = csr.publicKey as forge.pki.rsa.PublicKey;
      cert.serialNumber = "02";
      cert.validity.notBefore = new Date(Date.now() - 1000);
      cert.validity.notAfter = new Date(Date.now() + 86_400_000);
      cert.setSubject(csr.subject.attributes);
      cert.setIssuer(ca.cert.subject.attributes);
      cert.sign(ca.key, forge.md.sha256.create());
      return json(200, {
        deviceId: "dev-1",
        certificate: {
          certificatePem: forge.pki.certificateToPem(cert),
          certificateArn: "arn:mock:iot:local:cert/1",
          caPem: forge.pki.certificateToPem(ca.cert),
        },
        mqtt: { endpoint: "mqtt://127.0.0.1:1884", clientId: "rr-dev-1", username: "rr-dev-1", password: "pw", topics },
        iotCore: { thingName: "rr-thing-dev-1", certificateId: "cert-1", policyName: "pol", attachedAt: null },
        lastProvisionedAt: "2026-01-01T00:00:00.000Z",
      });
    });
    const api = new CloudApiClient({ baseUrl: "http://x.test", fetchImpl, getAccessToken: () => "tok" });
    const creds = await provisionAlexaDevice({
      api,
      deviceId: "dev-1",
      hostname: "box",
      platform: "win32",
      macAddresses: ["aa:bb:cc:dd:ee:ff"],
    });
    expect(AlexaDeviceCredentialsSchema.safeParse(creds).success).toBe(true);
    expect(creds).toMatchObject({ thingName: "rr-thing-dev-1", username: "rr-dev-1", password: "pw", topics });
    expect(creds.privateKeyPem).toContain("PRIVATE KEY");
    const privateBody = creds.privateKeyPem.replace(/-----[A-Z ]+-----|\s/g, "");
    for (const call of calls) {
      expect(call.body ?? "").not.toContain(privateBody);
      expect(call.body ?? "").not.toContain("PRIVATE KEY");
    }
    const intentBody = JSON.parse(calls[0]?.body ?? "{}") as Record<string, string>;
    expect(intentBody).toMatchObject({ normalizedMac: "AA:BB:CC:DD:EE:FF", keyAlgorithm: "RSA_2048" });
    expect(intentBody.idempotencyKey).toMatch(/^alexa-intent-/);
    const finalizeBody = JSON.parse(calls[1]?.body ?? "{}") as Record<string, unknown>;
    expect(finalizeBody).toMatchObject({ nonce: "n0nce", proofOfPossessionSignature: null });
    expect(String(finalizeBody.idempotencyKey)).toMatch(/^alexa-finalize-/);
    expect(calls[1]?.url).toContain("/provision-intents/int-1/finalize");
  });

  it("requires a MAC address", async () => {
    const { fetchImpl, calls } = stubFetch(() => json(500, {}));
    const api = new CloudApiClient({ baseUrl: "http://x.test", fetchImpl });
    await expect(
      provisionAlexaDevice({ api, deviceId: "d", hostname: "h", platform: "win32", macAddresses: [] }),
    ).rejects.toMatchObject({ errorCode: "NO_LOCAL_MAC" });
    expect(calls).toHaveLength(0);
  });
});
