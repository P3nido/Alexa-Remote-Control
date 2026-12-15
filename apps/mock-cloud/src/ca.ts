import { generateKeyPairSync, randomBytes } from "node:crypto";
import forge from "node-forge";
import { MockCloudError } from "./errors.js";

export interface MockCa {
  readonly certificatePem: string;
  /** Verifies the CSR signature and returns a client certificate (1 year) with the CSR subject. */
  signCsr(csrPem: string, now?: Date): { certificatePem: string; serialHex: string };
}

function randomSerialHex(): string {
  // leading 0x01 keeps the ASN.1 INTEGER positive
  return `01${randomBytes(15).toString("hex")}`;
}

/** Generates an in-memory CA (RSA-2048 via node:crypto; forge only builds/signs the certificates). */
export function createMockCa(now: Date = new Date()): MockCa {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const caKey = forge.pki.privateKeyFromPem(privateKey);
  const caPublic = forge.pki.publicKeyFromPem(publicKey);

  const subject = [
    { name: "commonName", value: "RemoteRelay Mock CA" },
    { name: "organizationName", value: "RemoteRelay Mock" },
  ];
  const caCert = forge.pki.createCertificate();
  caCert.publicKey = caPublic;
  caCert.serialNumber = randomSerialHex();
  caCert.validity.notBefore = new Date(now.getTime() - 60_000);
  caCert.validity.notAfter = new Date(now.getTime() + 10 * 365 * 86_400_000);
  caCert.setSubject(subject);
  caCert.setIssuer(subject);
  caCert.setExtensions([
    { name: "basicConstraints", cA: true, critical: true },
    { name: "keyUsage", keyCertSign: true, cRLSign: true, critical: true },
    { name: "subjectKeyIdentifier" },
  ]);
  caCert.sign(caKey, forge.md.sha256.create());
  const certificatePem = forge.pki.certificateToPem(caCert);

  return {
    certificatePem,
    signCsr(csrPem: string, at: Date = new Date()) {
      let csr: forge.pki.CertificateSigningRequest;
      try {
        csr = forge.pki.certificationRequestFromPem(csrPem);
      } catch {
        throw new MockCloudError(400, "invalid_csr", "CSR could not be parsed");
      }
      let verified = false;
      try {
        verified = csr.verify();
      } catch {
        verified = false;
      }
      if (!verified) {
        throw new MockCloudError(400, "invalid_csr", "CSR signature verification failed");
      }
      const csrKey = csr.publicKey as forge.pki.rsa.PublicKey | null | undefined;
      if (!csrKey || typeof csrKey.n?.bitLength !== "function" || csrKey.n.bitLength() < 2048) {
        throw new MockCloudError(400, "invalid_csr", "CSR must carry an RSA key of at least 2048 bits");
      }
      const serialHex = randomSerialHex();
      const cert = forge.pki.createCertificate();
      cert.publicKey = csrKey;
      cert.serialNumber = serialHex;
      cert.validity.notBefore = new Date(at.getTime() - 60_000);
      cert.validity.notAfter = new Date(at.getTime() + 365 * 86_400_000);
      cert.setSubject(csr.subject.attributes);
      cert.setIssuer(caCert.subject.attributes);
      cert.setExtensions([
        { name: "basicConstraints", cA: false },
        { name: "keyUsage", digitalSignature: true, keyEncipherment: true, critical: true },
        { name: "extKeyUsage", clientAuth: true },
      ]);
      cert.sign(caKey, forge.md.sha256.create());
      return { certificatePem: forge.pki.certificateToPem(cert), serialHex };
    },
  };
}
