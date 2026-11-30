import type { BrowserWindow } from "electron";
import * as Effect from "effect/Effect";

import type { PasskeyBackend, PasskeyCeremonyContext } from "./PasskeyBackend.ts";
import type { PasskeyCeremonyResult } from "./PasskeyBridge.ts";
import {
  isPublicSuffix,
  makeAssertion,
  makeRegistration,
  resolveRpId,
  toBytes,
} from "./PasskeyLocalAuthenticator.ts";
import type { makePasskeyStore, StoredPasskey } from "./PasskeyStore.ts";

const ES256 = -7;

const failure = (error: string): PasskeyCeremonyResult => ({ success: false, error });
const notAllowed = failure("NotAllowedError");

const isBufferSource = (value: unknown): value is BufferSource =>
  value instanceof ArrayBuffer || ArrayBuffer.isView(value);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const base64Url = (value: Uint8Array) => Buffer.from(value).toString("base64url");

const credentialIds = (descriptors: unknown) =>
  (Array.isArray(descriptors) ? descriptors : [])
    .filter(
      (descriptor: unknown): descriptor is { readonly id: BufferSource } =>
        isObject(descriptor) && descriptor.type === "public-key" && isBufferSource(descriptor.id),
    )
    .map((descriptor) => base64Url(toBytes(descriptor.id)));

const label = (passkey: StoredPasskey) =>
  passkey.displayName === "" || passkey.displayName === passkey.userName
    ? passkey.userName
    : `${passkey.displayName} (${passkey.userName})`;

export const makeLocalPasskeyBackend = (input: {
  readonly store: ReturnType<typeof makePasskeyStore>;
  readonly promptTouchID: (reason: string) => Promise<void>;
  readonly choose: (
    window: BrowserWindow,
    rpId: string,
    labels: ReadonlyArray<string>,
  ) => Promise<number | undefined>;
}): PasskeyBackend => {
  const { store, promptTouchID, choose } = input;
  // PasskeyStore.add is an unlocked read-modify-write, so registrations from any tab run one at a time.
  let lastCreate: Promise<unknown> = Promise.resolve();

  const create = async (
    publicKey: PublicKeyCredentialCreationOptions,
    context: PasskeyCeremonyContext,
  ): Promise<PasskeyCeremonyResult> => {
    const { rp, user, challenge }: Record<string, unknown> = { ...publicKey };
    if (
      !isObject(rp) ||
      (rp.id !== undefined && typeof rp.id !== "string") ||
      !isObject(user) ||
      !isBufferSource(user.id) ||
      typeof user.name !== "string" ||
      !isBufferSource(challenge)
    ) {
      return failure("TypeError");
    }
    const params: unknown = publicKey.pubKeyCredParams;
    if (params !== undefined && !Array.isArray(params)) return failure("TypeError");
    const allowsEs256 =
      params === undefined ||
      params.length === 0 ||
      params.some((param: unknown) => isObject(param) && param.alg === ES256);
    if (!allowsEs256) return failure("NotSupportedError");
    const rpId = resolveRpId(context.origin, rp.id, isPublicSuffix);
    if (rpId === undefined) return failure("SecurityError");

    const excluded = credentialIds(publicKey.excludeCredentials);
    const passkeys = await Effect.runPromise(store.list);
    if (
      passkeys.some((passkey) => passkey.rpId === rpId && excluded.includes(passkey.credentialId))
    ) {
      return failure("InvalidStateError");
    }

    await promptTouchID(`create a passkey for ${rpId}`);
    const registration = makeRegistration({ origin: context.origin, rpId, challenge });
    const credentialId = base64Url(registration.credentialId);
    await Effect.runPromise(
      store.add({
        credentialId,
        rpId,
        userHandle: base64Url(toBytes(user.id)),
        userName: user.name,
        displayName: typeof user.displayName === "string" ? user.displayName : "",
        privateKeyPkcs8: base64Url(registration.privateKeyPkcs8),
        createdAt: new Date().toISOString(),
      }),
    );
    return {
      success: true,
      data: {
        credentialId,
        clientDataJSON: base64Url(registration.clientDataJSON),
        attestationObject: base64Url(registration.attestationObject),
        authData: base64Url(registration.authData),
        publicKey: base64Url(registration.publicKeySpki),
        publicKeyAlgorithm: ES256,
        transports: ["internal"],
        extensions: { credProps: { rk: true } },
      },
    };
  };

  const get = async (
    publicKey: PublicKeyCredentialRequestOptions,
    context: PasskeyCeremonyContext,
  ): Promise<PasskeyCeremonyResult> => {
    const { challenge, rpId: requested }: Record<string, unknown> = { ...publicKey };
    if (!isBufferSource(challenge) || (requested !== undefined && typeof requested !== "string")) {
      return failure("TypeError");
    }
    const rpId = resolveRpId(context.origin, requested, isPublicSuffix);
    if (rpId === undefined) return failure("SecurityError");

    const allowed = credentialIds(publicKey.allowCredentials);
    const candidates = (await Effect.runPromise(store.list)).filter(
      (passkey) =>
        passkey.rpId === rpId && (allowed.length === 0 || allowed.includes(passkey.credentialId)),
    );
    const index =
      candidates.length > 1 ? await choose(context.window, rpId, candidates.map(label)) : 0;
    const passkey = index === undefined ? undefined : candidates[index];
    if (passkey === undefined) return notAllowed;

    await promptTouchID(`sign in to ${rpId}`);
    const assertion = makeAssertion({
      origin: context.origin,
      rpId,
      challenge,
      privateKeyPkcs8: new Uint8Array(Buffer.from(passkey.privateKeyPkcs8, "base64url")),
    });
    return {
      success: true,
      data: {
        credentialId: passkey.credentialId,
        clientDataJSON: base64Url(assertion.clientDataJSON),
        authenticatorData: base64Url(assertion.authenticatorData),
        signature: base64Url(assertion.signature),
        userHandle: passkey.userHandle,
      },
    };
  };

  return {
    create: (publicKey, context) => {
      const result = lastCreate.then(() => create(publicKey, context)).catch(() => notAllowed);
      lastCreate = result;
      return result;
    },
    get: (publicKey, context) => get(publicKey, context).catch(() => notAllowed),
  };
};
