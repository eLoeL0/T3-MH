import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";

import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import { makePasskeyStore, PasskeyStoreError, type StoredPasskey } from "./PasskeyStore.ts";

const FILE_PATH = "/state/browser-passkeys.bin";

const passkey: StoredPasskey = {
  credentialId: "Y3JlZA",
  rpId: "example.com",
  userHandle: "dXNlcg",
  userName: "ada@example.com",
  displayName: "Ada",
  privateKeyPkcs8: "a2V5",
  createdAt: "2026-11-30T10:00:00.000Z",
};

const reversed = (bytes: Uint8Array) => Uint8Array.from(bytes).reverse();

const safeStorage: ElectronSafeStorage.ElectronSafeStorage["Service"] = {
  isEncryptionAvailable: Effect.succeed(true),
  encryptString: (value) => Effect.succeed(reversed(new TextEncoder().encode(value))),
  decryptString: (value) => {
    const text = new TextDecoder().decode(reversed(value));
    return text.startsWith("{")
      ? Effect.succeed(text)
      : Effect.fail(new ElectronSafeStorage.ElectronSafeStorageDecryptError({ cause: text }));
  },
  selectedStorageBackend: Effect.succeedNone,
};

const makeMemoryFileSystem = (initial: ReadonlyArray<readonly [string, Uint8Array]> = []) => {
  const files = new Map(initial);
  const calls: Array<string> = [];
  const notFound = (path: string) =>
    PlatformError.systemError({
      _tag: "NotFound",
      module: "FileSystem",
      method: "readFile",
      pathOrDescriptor: path,
    });
  const fileSystem = FileSystem.makeNoop({
    readFile: (path) => {
      const bytes = files.get(path);
      return bytes === undefined ? Effect.fail(notFound(path)) : Effect.succeed(bytes);
    },
    writeFile: (path, data) =>
      Effect.sync(() => {
        calls.push(`write ${path}`);
        files.set(path, data);
      }),
    rename: (from, to) => {
      const bytes = files.get(from);
      if (bytes === undefined) return Effect.fail(notFound(from));
      return Effect.sync(() => {
        calls.push(`rename ${from} ${to}`);
        files.delete(from);
        files.set(to, bytes);
      });
    },
  });
  return { fileSystem, files, calls };
};

describe("PasskeyStore", () => {
  it.effect("list on a missing file is empty", () =>
    Effect.gen(function* () {
      const { fileSystem } = makeMemoryFileSystem();
      const store = makePasskeyStore({ fileSystem, safeStorage, filePath: FILE_PATH });
      assert.deepStrictEqual(yield* store.list, []);
    }),
  );

  it.effect("put then list returns the passkey, one per account", () =>
    Effect.gen(function* () {
      const { fileSystem } = makeMemoryFileSystem();
      const store = makePasskeyStore({ fileSystem, safeStorage, filePath: FILE_PATH });
      yield* store.put(passkey);
      assert.deepStrictEqual(yield* store.list, [passkey]);

      const otherAccount = { ...passkey, credentialId: "b3RoZXI", userHandle: "b3RoZXI" };
      const replacement = { ...passkey, credentialId: "bmV3" };
      yield* store.put(otherAccount);
      yield* store.put(replacement);
      assert.deepStrictEqual(yield* store.list, [otherAccount, replacement]);
    }),
  );

  it.effect("put writes through a temp file and rename", () =>
    Effect.gen(function* () {
      const { fileSystem, files, calls } = makeMemoryFileSystem();
      const store = makePasskeyStore({ fileSystem, safeStorage, filePath: FILE_PATH });
      yield* store.put(passkey);
      assert.deepStrictEqual(calls, [
        `write ${FILE_PATH}.tmp`,
        `rename ${FILE_PATH}.tmp ${FILE_PATH}`,
      ]);
      assert.deepStrictEqual([...files.keys()], [FILE_PATH]);
      const plaintext = new TextDecoder().decode(reversed(files.get(FILE_PATH)!));
      assert.deepStrictEqual(JSON.parse(plaintext), { version: 1, passkeys: [passkey] });
    }),
  );

  it.effect("list fails on a file that will not decrypt", () =>
    Effect.gen(function* () {
      const { fileSystem } = makeMemoryFileSystem([[FILE_PATH, Uint8Array.of(1, 2, 3)]]);
      const store = makePasskeyStore({ fileSystem, safeStorage, filePath: FILE_PATH });
      const error = yield* Effect.flip(store.list);
      assert.instanceOf(error, PasskeyStoreError);
    }),
  );

  it.effect("put refuses to overwrite an unreadable store", () =>
    Effect.gen(function* () {
      const original = Uint8Array.of(1, 2, 3);
      const { fileSystem, files, calls } = makeMemoryFileSystem([[FILE_PATH, original]]);
      const store = makePasskeyStore({ fileSystem, safeStorage, filePath: FILE_PATH });
      const error = yield* Effect.flip(store.put(passkey));
      assert.instanceOf(error, PasskeyStoreError);
      assert.deepStrictEqual(calls, []);
      assert.deepStrictEqual(files.get(FILE_PATH), Uint8Array.of(1, 2, 3));
    }),
  );
});
