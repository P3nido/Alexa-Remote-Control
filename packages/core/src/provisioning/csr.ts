import { generateKeyPairSync } from "node:crypto";
import forge from "node-forge";

export interface KeyAndCsr {
  privateKeyPem: string;
  csrPem: string;
}

/** Generates an RSA-2048 key pair and a SHA-256 signed PKCS#10 request. The private key never leaves the host. */
export function generateKeyAndCsr(input: { hostname: string; platform: string }): KeyAndCsr {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();

  const forgePrivate = forge.pki.privateKeyFromPem(privateKeyPem);
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = forge.pki.publicKeyFromPem(publicKeyPem);
  csr.setSubject([
    { name: "commonName", value: `RemoteRelay ${input.hostname}` },
    { name: "organizationName", value: "RemoteRelay" },
    { name: "organizationalUnitName", value: input.platform },
  ]);
  csr.sign(forgePrivate, forge.md.sha256.create());
  return { privateKeyPem, csrPem: forge.pki.certificationRequestToPem(csr) };
}
