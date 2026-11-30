import type { BrowserWindow } from "electron";
import * as DateTime from "effect/DateTime";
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

// Never log `cause`: a decode failure can carry the stored private key.
const describeFailure = (error: unknown) =>
  error instanceof Error
    ? { error: error.name, message: error.message }
    : { error: typeof error, message: "" };

const label = (passkey: StoredPasskey) =>
  passkey.displayName === "" || passkey.displayName === passkey.userName
    ? passkey.userName
    : `${passkey.displayName} (${passkey.userName})`;

export const makeLocalPasskeyBackend = (input: {
  readonly store: ReturnType<typeof makePasskeyStore>;
  readonly canPromptTouchID: () => boolean;
  readonly promptTouchID: (reason: string) => Promise<void>;
  readonly choose: (
    window: BrowserWindow,
    rpId: string,
    labels: ReadonlyArray<string>,
  ) => Promise<number | undefined>;
  readonly warn: (
    message: string,
    details: { readonly error: string; readonly message: string },
  ) => void;
}): PasskeyBackend => {
  const { store, canPromptTouchID, promptTouchID, choose, warn } = input;
  const userVerified = (reason: string) =>
    promptTouchID(reason).then(
      () => true,
      () => false,
    );
  // PasskeyStore.put is an unlocked read-modify-write, so store steps from any tab run one at a time.
  let storeQueue: Promise<unknown> = Promise.resolve();
  const withStoreLock = <A>(task: () => Promise<A>) => {
    const result = storeQueue.then(task);
    storeQueue = result.catch(() => undefined);
    return result;
  };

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
    if (!canPromptTouchID()) return notAllowed;

    const excluded = credentialIds(publicKey.excludeCredentials);
    const isExcluded = (passkeys: ReadonlyArray<StoredPasskey>) =>
      passkeys.some((passkey) => passkey.rpId === rpId && excluded.includes(passkey.credentialId));
    if (isExcluded(await Effect.runPromise(store.list))) return failure("InvalidStateError");

    if (!(await userVerified(`create a passkey for ${rpId}`))) return notAllowed;
    const registration = makeRegistration({ origin: context.origin, rpId, challenge });
    const credentialId = base64Url(registration.credentialId);
    const passkey: StoredPasskey = {
      credentialId,
      rpId,
      userHandle: base64Url(toBytes(user.id)),
      userName: user.name,
      displayName: typeof user.displayName === "string" ? user.displayName : "",
      privateKeyPkcs8: base64Url(registration.privateKeyPkcs8),
      createdAt: DateTime.formatIso(await Effect.runPromise(DateTime.now)),
    };
    const stored = await withStoreLock(async () => {
      if (isExcluded(await Effect.runPromise(store.list))) return false;
      await Effect.runPromise(store.put(passkey));
      return true;
    });
    if (!stored) return failure("InvalidStateError");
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
    if (!canPromptTouchID()) return notAllowed;

    const allowed = credentialIds(publicKey.allowCredentials);
    const candidates = (await Effect.runPromise(store.list)).filter(
      (passkey) =>
        passkey.rpId === rpId && (allowed.length === 0 || allowed.includes(passkey.credentialId)),
    );
    const index =
      candidates.length > 1 ? await choose(context.window, rpId, candidates.map(label)) : 0;
    const passkey = index === undefined ? undefined : candidates[index];
    if (passkey === undefined) return notAllowed;

    if (!(await userVerified(`sign in to ${rpId}`))) return notAllowed;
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

  const failed = (ceremony: string) => (error: unknown) => {
    warn(`In-app browser passkey ${ceremony} failed.`, describeFailure(error));
    return notAllowed;
  };
  return {
    create: (publicKey, context) => create(publicKey, context).catch(failed("registration")),
    get: (publicKey, context) => get(publicKey, context).catch(failed("sign-in")),
  };
};
