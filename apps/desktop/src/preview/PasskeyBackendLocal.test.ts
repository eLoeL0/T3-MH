// oxlint-disable effecttsgo/node-builtin-import -- Verifies P-256 ECDSA signatures, which Effect crypto does not cover.
import * as NodeCrypto from "node:crypto";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type { BrowserWindow } from "electron";

import type { PasskeyCeremonyContext } from "./PasskeyBackend.ts";
import { makeLocalPasskeyBackend } from "./PasskeyBackendLocal.ts";
import type { PasskeyCeremonyResult } from "./PasskeyBridge.ts";
import { PasskeyStoreError, type StoredPasskey } from "./PasskeyStore.ts";

const hostWindow = {} as BrowserWindow;
const context: PasskeyCeremonyContext = {
  origin: "https://login.example.com",
  nativeWindowHandle: Buffer.alloc(8),
  window: hostWindow,
};

const offsetView = (bytes: ReadonlyArray<number>) =>
  new Uint8Array(Uint8Array.from([0xff, ...bytes, 0xff]).buffer, 1, bytes.length);

const creationOptions = (
  overrides: Partial<PublicKeyCredentialCreationOptions> = {},
): PublicKeyCredentialCreationOptions => ({
  rp: { name: "Example", id: "example.com" },
  user: { id: offsetView([1, 2, 3]), name: "ada@example.com", displayName: "Ada" },
  challenge: offsetView([9, 8, 7, 6]),
  pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  ...overrides,
});

const requestOptions = (
  overrides: Partial<PublicKeyCredentialRequestOptions> = {},
): PublicKeyCredentialRequestOptions => ({
  challenge: offsetView([5, 4, 3]),
  rpId: "example.com",
  ...overrides,
});

const makeHarness = (options: { readonly failStore?: boolean } = {}) => {
  let passkeys: ReadonlyArray<StoredPasskey> = [];
  const prompts: Array<string> = [];
  const chooserCalls: Array<ReadonlyArray<string>> = [];
  const warnings: Array<readonly [string, unknown]> = [];
  const state: {
    canPromptTouchID: boolean;
    touchId: "allow" | "cancel";
    touchIdGate: Promise<void>;
    onPrompt: () => void;
    choice: number | undefined;
  } = {
    canPromptTouchID: true,
    touchId: "allow",
    touchIdGate: Promise.resolve(),
    onPrompt: () => {},
    choice: 0,
  };
  const failure = Effect.fail(new PasskeyStoreError({ cause: "disk" }));
  const store = {
    list: options.failStore ? failure : Effect.sync(() => passkeys),
    put: (passkey: StoredPasskey) =>
      options.failStore
        ? failure
        : Effect.gen(function* () {
            const current = passkeys;
            yield* Effect.promise(() => Promise.resolve());
            passkeys = [
              ...current.filter(
                (stored) =>
                  stored.rpId !== passkey.rpId || stored.userHandle !== passkey.userHandle,
              ),
              passkey,
            ];
          }),
  };
  const backend = makeLocalPasskeyBackend({
    store,
    canPromptTouchID: () => state.canPromptTouchID,
    promptTouchID: async (reason) => {
      prompts.push(reason);
      state.onPrompt();
      await state.touchIdGate;
      if (state.touchId === "cancel") throw new Error("cancelled");
    },
    choose: async (window, _rpId, labels) => {
      assert.strictEqual(window, hostWindow);
      chooserCalls.push(labels);
      return state.choice;
    },
    warn: (message, details) => warnings.push([message, details]),
  });
  return { backend, prompts, chooserCalls, warnings, state, stored: () => passkeys };
};

const errorOf = (result: PasskeyCeremonyResult) => (result.success ? "success" : result.error);

const createData = async (
  harness: ReturnType<typeof makeHarness>,
  options: PublicKeyCredentialCreationOptions = creationOptions(),
) => {
  const result = await harness.backend.create(options, context);
  if (!result.success || !("attestationObject" in result.data)) {
    throw new Error(`create failed: ${errorOf(result)}`);
  }
  return result.data;
};

const graceOptions = () =>
  creationOptions({
    user: { id: offsetView([7]), name: "grace@example.com", displayName: "grace@example.com" },
  });

const credentialIdBytes = (credentialId: string) =>
  new Uint8Array(Buffer.from(credentialId, "base64url"));

describe("makeLocalPasskeyBackend", () => {
  it("create then get round trip", async () => {
    const harness = makeHarness();
    const created = await createData(harness);
    assert.strictEqual(created.publicKeyAlgorithm, -7);
    assert.deepStrictEqual(created.transports, ["internal"]);
    assert.deepStrictEqual(created.extensions, { credProps: { rk: true } });
    assert.deepStrictEqual(harness.prompts, ["create a passkey for example.com"]);

    const result = await harness.backend.get(requestOptions(), context);
    if (!result.success || !("signature" in result.data)) {
      throw new Error(`get failed: ${errorOf(result)}`);
    }
    const data = result.data;
    assert.strictEqual(data.credentialId, created.credentialId);
    assert.strictEqual(data.userHandle, Buffer.from([1, 2, 3]).toString("base64url"));
    assert.isUndefined(data.extensions);
    assert.deepStrictEqual(harness.prompts.at(-1), "sign in to example.com");

    const authenticatorData = Buffer.from(data.authenticatorData, "base64url");
    const clientData = Buffer.from(data.clientDataJSON, "base64url");
    const signed = Buffer.concat([
      authenticatorData,
      NodeCrypto.createHash("sha256").update(clientData).digest(),
    ]);
    const publicKey = NodeCrypto.createPublicKey({
      key: Buffer.from(created.publicKey, "base64url"),
      format: "der",
      type: "spki",
    });
    assert.isTrue(
      NodeCrypto.verify("sha256", signed, publicKey, Buffer.from(data.signature, "base64url")),
    );
    assert.strictEqual(
      JSON.parse(clientData.toString("utf8")).challenge,
      Buffer.from([5, 4, 3]).toString("base64url"),
    );
  });

  it("create rejects non-ES256 params", async () => {
    const harness = makeHarness();
    const result = await harness.backend.create(
      creationOptions({ pubKeyCredParams: [{ type: "public-key", alg: -257 }] }),
      context,
    );
    assert.strictEqual(errorOf(result), "NotSupportedError");
    assert.deepStrictEqual(harness.prompts, []);
  });

  it("create with a matching excludeCredentials", async () => {
    const harness = makeHarness();
    const created = await createData(harness);
    const result = await harness.backend.create(
      creationOptions({
        excludeCredentials: [{ type: "public-key", id: credentialIdBytes(created.credentialId) }],
      }),
      context,
    );
    assert.strictEqual(errorOf(result), "InvalidStateError");
    assert.strictEqual(harness.prompts.length, 1);
  });

  it("create and get cancelled at Touch ID", async () => {
    const harness = makeHarness();
    harness.state.touchId = "cancel";
    const result = await harness.backend.create(creationOptions(), context);
    assert.strictEqual(errorOf(result), "NotAllowedError");
    assert.deepStrictEqual(harness.stored(), []);

    harness.state.touchId = "allow";
    await createData(harness);
    harness.state.touchId = "cancel";
    const got = await harness.backend.get(requestOptions(), context);
    assert.strictEqual(errorOf(got), "NotAllowedError");
    assert.deepStrictEqual(harness.prompts.at(-1), "sign in to example.com");
    assert.deepStrictEqual(harness.warnings, []);
  });

  it("create rejects malformed options", async () => {
    const harness = makeHarness();
    const { rp: _rp, ...withoutRp } = creationOptions();
    const { user: _user, ...withoutUser } = creationOptions();
    const { challenge: _challenge, ...withoutChallenge } = creationOptions();
    for (const options of [withoutRp, withoutUser, withoutChallenge]) {
      const result = await harness.backend.create(
        options as PublicKeyCredentialCreationOptions,
        context,
      );
      assert.strictEqual(errorOf(result), "TypeError");
    }
    const { challenge: _missing, ...getWithoutChallenge } = requestOptions();
    const result = await harness.backend.get(
      getWithoutChallenge as PublicKeyCredentialRequestOptions,
      context,
    );
    assert.strictEqual(errorOf(result), "TypeError");
    assert.deepStrictEqual(harness.prompts, []);
  });

  it("overlapping creates both end up in the store", async () => {
    const harness = makeHarness();
    const release = Promise.withResolvers<void>();
    const bothPrompted = Promise.withResolvers<void>();
    harness.state.touchIdGate = release.promise;
    harness.state.onPrompt = () => {
      if (harness.prompts.length === 2) bothPrompted.resolve();
    };
    const pending = Promise.all([
      harness.backend.create(creationOptions(), context),
      harness.backend.create(graceOptions(), context),
    ]);
    await bothPrompted.promise;
    release.resolve();
    const results = await pending;
    assert.deepStrictEqual(results.map(errorOf), ["success", "success"]);
    assert.strictEqual(harness.stored().length, 2);
  });

  it("get from another site", async () => {
    const harness = makeHarness();
    await createData(harness);
    const result = await harness.backend.get(
      { challenge: offsetView([5, 4, 3]) },
      {
        ...context,
        origin: "https://other.example.org",
      },
    );
    assert.strictEqual(errorOf(result), "NotAllowedError");
    assert.strictEqual(harness.prompts.length, 1);
  });

  it("get honours allowCredentials", async () => {
    const harness = makeHarness();
    await createData(harness);
    const second = await createData(harness, graceOptions());
    const result = await harness.backend.get(
      requestOptions({
        allowCredentials: [{ type: "public-key", id: credentialIdBytes(second.credentialId) }],
      }),
      context,
    );
    assert.isTrue(result.success && result.data.credentialId === second.credentialId);
    assert.deepStrictEqual(harness.chooserCalls, []);

    const unlisted = await harness.backend.get(
      requestOptions({ allowCredentials: [{ type: "public-key", id: offsetView([4, 4, 4]) }] }),
      context,
    );
    assert.strictEqual(errorOf(unlisted), "NotAllowedError");
  });

  it("get with two passkeys asks the chooser", async () => {
    const harness = makeHarness();
    await createData(harness);
    const second = await createData(harness, graceOptions());
    harness.state.choice = 1;
    const result = await harness.backend.get(requestOptions(), context);
    assert.isTrue(result.success && result.data.credentialId === second.credentialId);
    assert.deepStrictEqual(harness.chooserCalls, [["Ada (ada@example.com)", "grace@example.com"]]);

    harness.state.choice = undefined;
    const promptsBefore = harness.prompts.length;
    const dismissed = await harness.backend.get(requestOptions(), context);
    assert.strictEqual(errorOf(dismissed), "NotAllowedError");
    assert.strictEqual(harness.prompts.length, promptsBefore);
    assert.deepStrictEqual(harness.warnings, []);
  });

  it("registering the same account again leaves one passkey, so get skips the chooser", async () => {
    const harness = makeHarness();
    await createData(harness);
    const latest = await createData(harness);
    assert.deepStrictEqual(
      harness.stored().map((passkey) => passkey.credentialId),
      [latest.credentialId],
    );
    const result = await harness.backend.get(requestOptions(), context);
    assert.isTrue(result.success && result.data.credentialId === latest.credentialId);
    assert.deepStrictEqual(harness.chooserCalls, []);
  });

  it("store failure, and no Touch ID", async () => {
    const harness = makeHarness({ failStore: true });
    assert.strictEqual(
      errorOf(await harness.backend.create(creationOptions(), context)),
      "NotAllowedError",
    );
    assert.strictEqual(
      errorOf(await harness.backend.get(requestOptions(), context)),
      "NotAllowedError",
    );
    assert.deepStrictEqual(harness.prompts, []);
    const storeFailure = {
      error: "PasskeyStoreError",
      message: "The in-app browser passkey store could not be read or written.",
    };
    assert.deepStrictEqual(harness.warnings, [
      ["In-app browser passkey registration failed.", storeFailure],
      ["In-app browser passkey sign-in failed.", storeFailure],
    ]);

    harness.state.canPromptTouchID = false;
    const withoutTouchID = await Promise.all([
      harness.backend.create(creationOptions(), context),
      harness.backend.get(requestOptions(), context),
    ]);
    assert.deepStrictEqual(withoutTouchID.map(errorOf), ["NotAllowedError", "NotAllowedError"]);
    assert.strictEqual(harness.warnings.length, 2, "the store is never read without Touch ID");
    assert.deepStrictEqual(harness.prompts, []);
  });

  it("bad rpId", async () => {
    const harness = makeHarness();
    const created = await harness.backend.create(
      creationOptions({ rp: { name: "Example", id: "other.org" } }),
      context,
    );
    assert.strictEqual(errorOf(created), "SecurityError");
    const got = await harness.backend.get(requestOptions({ rpId: "com" }), context);
    assert.strictEqual(errorOf(got), "SecurityError");
    assert.deepStrictEqual(harness.prompts, []);
  });
});
