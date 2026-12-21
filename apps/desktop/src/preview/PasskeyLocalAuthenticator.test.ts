// oxlint-disable effecttsgo/node-builtin-import -- Verifies P-256 ECDSA signatures, which Effect crypto does not cover.
import * as NodeCrypto from "node:crypto";

import { assert, describe, it } from "@effect/vitest";

import { authenticatorDataFromAttestation } from "./PasskeyAttestation.ts";
import {
  isPublicSuffix,
  makeAssertion,
  makeRegistration,
  resolveRpId,
  toBytes,
} from "./PasskeyLocalAuthenticator.ts";

const origin = "https://login.efaktura.sk";
const rpId = "login.efaktura.sk";
const sha256 = (value: Uint8Array | string) =>
  NodeCrypto.createHash("sha256").update(value).digest();
const hex = (value: Uint8Array) => Buffer.from(value).toString("hex");

const cborMap = (entries: ReadonlyArray<readonly [Uint8Array, Uint8Array]>) =>
  Buffer.concat([Buffer.from([0xa0 + entries.length]), ...entries.flat()]);
const cborText = (value: string) =>
  Buffer.concat([Buffer.from([0x60 + value.length]), Buffer.from(value)]);
const cborInt = (value: number) => Buffer.from([value >= 0 ? value : 0x20 + (-1 - value)]);
const cborBytes32 = (value: Uint8Array) => Buffer.concat([Buffer.from([0x58, 32]), value]);

describe("resolveRpId", () => {
  const cases: ReadonlyArray<readonly [string, string | undefined, string | undefined]> = [
    [origin, undefined, "login.efaktura.sk"],
    [origin, "efaktura.sk", "efaktura.sk"],
    [origin, "sk", undefined],
    [origin, "other.sk", undefined],
    ["https://evilefaktura.sk", "efaktura.sk", undefined],
    ["http://localhost:3000", undefined, "localhost"],
  ];
  it.each(cases)("%s with %s", (from, requested, expected) => {
    assert.strictEqual(resolveRpId(from, requested, isPublicSuffix), expected);
  });
});

describe("makeRegistration", () => {
  const challenge = NodeCrypto.randomBytes(32);
  const registration = makeRegistration({ origin, rpId, challenge });

  it("lays out authData with the attested credential", () => {
    const { authData, credentialId } = registration;
    assert.strictEqual(credentialId.length, 32);
    assert.strictEqual(hex(authData.subarray(0, 32)), hex(sha256(rpId)));
    assert.strictEqual(authData[32], 0x45);
    assert.strictEqual(hex(authData.subarray(33, 37)), "00000000");
    assert.strictEqual(hex(authData.subarray(37, 53)), "00".repeat(16));
    assert.strictEqual(hex(authData.subarray(53, 55)), "0020");
    assert.strictEqual(hex(authData.subarray(55, 87)), hex(credentialId));

    const jwk = NodeCrypto.createPublicKey({
      key: Buffer.from(registration.publicKeySpki),
      format: "der",
      type: "spki",
    }).export({ format: "jwk" });
    const x = Buffer.from(jwk.x ?? "", "base64url");
    const y = Buffer.from(jwk.y ?? "", "base64url");
    const cose = cborMap([
      [cborInt(1), cborInt(2)],
      [cborInt(3), cborInt(-7)],
      [cborInt(-1), cborInt(1)],
      [cborInt(-2), cborBytes32(x)],
      [cborInt(-3), cborBytes32(y)],
    ]);
    assert.strictEqual(hex(authData.subarray(87)), hex(cose));
  });

  it("wraps authData in a none attestation object", () => {
    const { attestationObject, authData } = registration;
    assert.deepStrictEqual(authenticatorDataFromAttestation(attestationObject), authData);
    const expected = cborMap([
      [cborText("fmt"), cborText("none")],
      [cborText("attStmt"), cborMap([])],
      [cborText("authData"), Buffer.concat([Buffer.from([0x58, authData.length]), authData])],
    ]);
    assert.strictEqual(authData.length, 164);
    assert.strictEqual(hex(attestationObject), hex(expected));
  });

  it("writes create clientDataJSON from only the challenge view's range", () => {
    const backing = new Uint8Array([9, 9, 9, 1, 2, 3, 4, 9, 9]);
    const view = new Uint8Array(backing.buffer, 3, 4);
    const { clientDataJSON } = makeRegistration({ origin, rpId, challenge: view });
    assert.deepStrictEqual(JSON.parse(new TextDecoder().decode(clientDataJSON)), {
      type: "webauthn.create",
      challenge: Buffer.from([1, 2, 3, 4]).toString("base64url"),
      origin,
      crossOrigin: false,
    });
    assert.deepStrictEqual(toBytes(view), new Uint8Array([1, 2, 3, 4]));
  });
});

describe("makeAssertion", () => {
  it("signs authenticatorData and the clientDataJSON hash with the registered key", () => {
    const registration = makeRegistration({ origin, rpId, challenge: NodeCrypto.randomBytes(32) });
    const challenge = NodeCrypto.randomBytes(32);
    const assertion = makeAssertion({
      origin,
      rpId,
      challenge,
      privateKeyPkcs8: registration.privateKeyPkcs8,
    });

    assert.strictEqual(assertion.authenticatorData.length, 37);
    assert.strictEqual(hex(assertion.authenticatorData), `${hex(sha256(rpId))}05${"00".repeat(4)}`);
    assert.deepStrictEqual(JSON.parse(new TextDecoder().decode(assertion.clientDataJSON)), {
      type: "webauthn.get",
      challenge: challenge.toString("base64url"),
      origin,
      crossOrigin: false,
    });
    assert.isTrue(
      NodeCrypto.verify(
        "sha256",
        Buffer.concat([assertion.authenticatorData, sha256(assertion.clientDataJSON)]),
        { key: Buffer.from(registration.publicKeySpki), format: "der", type: "spki" },
        assertion.signature,
      ),
    );
  });
});
