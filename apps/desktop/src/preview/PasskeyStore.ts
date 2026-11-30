import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import type { ElectronSafeStorage } from "../electron/ElectronSafeStorage.ts";

export const StoredPasskey = Schema.Struct({
  credentialId: Schema.String,
  rpId: Schema.String,
  userHandle: Schema.String,
  userName: Schema.String,
  displayName: Schema.String,
  privateKeyPkcs8: Schema.String,
  createdAt: Schema.String,
});
export type StoredPasskey = typeof StoredPasskey.Type;

const PasskeyStoreDocumentJson = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    passkeys: Schema.Array(StoredPasskey),
  }),
);
const decodeDocument = Schema.decodeEffect(PasskeyStoreDocumentJson);
const encodeDocument = Schema.encodeEffect(PasskeyStoreDocumentJson);

export class PasskeyStoreError extends Schema.TaggedError<PasskeyStoreError>()(
  "PasskeyStoreError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "The in-app browser passkey store could not be read or written.";
  }
}

const toStoreError = (cause: unknown) => new PasskeyStoreError({ cause });

export const makePasskeyStore = (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly safeStorage: ElectronSafeStorage["Service"];
  readonly filePath: string;
}) => {
  const { fileSystem, safeStorage, filePath } = input;
  const tempPath = `${filePath}.tmp`;

  const list: Effect.Effect<ReadonlyArray<StoredPasskey>, PasskeyStoreError> = Effect.gen(
    function* () {
      const bytes = yield* fileSystem.readFile(filePath).pipe(
        Effect.map((value): Uint8Array | null => value),
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeed(null),
        ),
      );
      if (bytes === null) return [];
      const json = yield* safeStorage.decryptString(bytes);
      const document = yield* decodeDocument(json);
      return document.passkeys;
    },
  ).pipe(Effect.mapError(toStoreError), Effect.withSpan("PasskeyStore.list"));

  /** Replaces the passkey for the same account, as a CTAP2 authenticator does. */
  const put = Effect.fn("PasskeyStore.put")(function* (passkey: StoredPasskey) {
    const others = (yield* list).filter(
      (stored) => stored.rpId !== passkey.rpId || stored.userHandle !== passkey.userHandle,
    );
    yield* Effect.gen(function* () {
      const json = yield* encodeDocument({ version: 1, passkeys: [...others, passkey] });
      const encrypted = yield* safeStorage.encryptString(json);
      yield* fileSystem.writeFile(tempPath, encrypted);
      yield* fileSystem.rename(tempPath, filePath);
    }).pipe(Effect.mapError(toStoreError));
  });

  return { list, put };
};
