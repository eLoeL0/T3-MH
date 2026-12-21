// oxlint-disable effecttsgo/node-builtin-import -- Effect crypto has no P-256 key generation or ECDSA DER signing.
import * as NodeCrypto from "node:crypto";

import { getPublicSuffix } from "tldts";

const ES256 = -7;
const FLAG_UP_UV = 0x05;
const FLAG_ATTESTED = 0x40;

// WebAuthn rejects public suffix RP IDs, including private registries such as github.io.
export const isPublicSuffix = (domain: string) =>
  domain !== "localhost" && getPublicSuffix(domain, { allowPrivateDomains: true }) === domain;

export const resolveRpId = (
  origin: string,
  requested: string | undefined,
  isPublicSuffix: (domain: string) => boolean,
) => {
  let host: string;
  try {
    host = new URL(origin).hostname;
  } catch {
    return undefined;
  }
  if (requested === undefined) return host;
  const rpId = requested.toLowerCase();
  if (host !== rpId && !host.endsWith(`.${rpId}`)) return undefined;
  return isPublicSuffix(rpId) ? undefined : rpId;
};

export const toBytes = (value: BufferSource) =>
  ArrayBuffer.isView(value)
    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice()
    : new Uint8Array(value).slice();

type CborValue = number | string | Uint8Array | ReadonlyArray<readonly [CborValue, CborValue]>;

const cborHead = (major: number, value: number) => {
  const type = major << 5;
  if (value < 24) return [type | value];
  if (value < 0x100) return [type | 24, value];
  if (value < 0x10000) return [type | 25, value >> 8, value & 0xff];
  return [
    type | 26,
    (value >>> 24) & 0xff,
    (value >> 16) & 0xff,
    (value >> 8) & 0xff,
    value & 0xff,
  ];
};

const cborEncode = (value: CborValue): Uint8Array => {
  if (typeof value === "number") {
    return Uint8Array.from(value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value));
  }
  if (typeof value === "string") {
    const text = new TextEncoder().encode(value);
    return concat(Uint8Array.from(cborHead(3, text.length)), text);
  }
  if (value instanceof Uint8Array) return concat(Uint8Array.from(cborHead(2, value.length)), value);
  return concat(
    Uint8Array.from(cborHead(5, value.length)),
    ...value.flatMap(([key, entry]) => [cborEncode(key), cborEncode(entry)]),
  );
};

const concat = (...parts: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

const sha256 = (value: Uint8Array | string) =>
  new Uint8Array(NodeCrypto.createHash("sha256").update(value).digest());

const clientData = (
  type: "webauthn.create" | "webauthn.get",
  origin: string,
  challenge: BufferSource,
) =>
  new TextEncoder().encode(
    JSON.stringify({
      type,
      challenge: Buffer.from(toBytes(challenge)).toString("base64url"),
      origin,
      crossOrigin: false,
    }),
  );

const authenticatorHeader = (rpId: string, flags: number) =>
  concat(sha256(rpId), Uint8Array.of(flags, 0, 0, 0, 0));

export const makeRegistration = (input: {
  origin: string;
  rpId: string;
  challenge: BufferSource;
}) => {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const credentialId = new Uint8Array(NodeCrypto.randomBytes(32));
  const coseKey = cborEncode([
    [1, 2],
    [3, ES256],
    [-1, 1],
    [-2, new Uint8Array(Buffer.from(jwk.x ?? "", "base64url"))],
    [-3, new Uint8Array(Buffer.from(jwk.y ?? "", "base64url"))],
  ]);
  const authData = concat(
    authenticatorHeader(input.rpId, FLAG_UP_UV | FLAG_ATTESTED),
    new Uint8Array(16),
    Uint8Array.of(credentialId.length >> 8, credentialId.length & 0xff),
    credentialId,
    coseKey,
  );
  return {
    credentialId,
    privateKeyPkcs8: new Uint8Array(privateKey.export({ type: "pkcs8", format: "der" })),
    clientDataJSON: clientData("webauthn.create", input.origin, input.challenge),
    authData,
    attestationObject: cborEncode([
      ["fmt", "none"],
      ["attStmt", []],
      ["authData", authData],
    ]),
    publicKeySpki: new Uint8Array(publicKey.export({ type: "spki", format: "der" })),
  };
};

export const makeAssertion = (input: {
  origin: string;
  rpId: string;
  challenge: BufferSource;
  privateKeyPkcs8: Uint8Array;
}) => {
  const clientDataJSON = clientData("webauthn.get", input.origin, input.challenge);
  const authenticatorData = authenticatorHeader(input.rpId, FLAG_UP_UV);
  const key = NodeCrypto.createPrivateKey({
    key: Buffer.from(input.privateKeyPkcs8),
    format: "der",
    type: "pkcs8",
  });
  const signature = NodeCrypto.sign("sha256", concat(authenticatorData, sha256(clientDataJSON)), {
    key,
    dsaEncoding: "der",
  });
  return { clientDataJSON, authenticatorData, signature: new Uint8Array(signature) };
};
