import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CoordinatorAsk } from "@t3tools/contracts/coordinatorNotes";
import { emptyCoordinatorNotes, withAsk } from "@t3tools/shared/coordinatorNotes";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "./config.ts";
import * as CoordinatorNotes from "./coordinatorNotes.ts";

/** Runs with a service that starts on `baseDir`, as a server start does. */
const startedOn = <A, E>(
  baseDir: string,
  body: Effect.Effect<A, E, CoordinatorNotes.CoordinatorNotesService | ServerConfig.ServerConfig>,
) =>
  body.pipe(
    Effect.provide(
      CoordinatorNotes.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), baseDir)),
      ),
    ),
  );

const notesNow = Effect.flatMap(CoordinatorNotes.CoordinatorNotesService, ({ get }) => get);

it.layer(Layer.merge(NodeServices.layer, NodeCrypto.layer))("CoordinatorNotesService", (it) => {
  const tempDir = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.makeTempDirectoryScoped({ prefix: "coordinator-notes-test-" });
  });

  it.effect("keeps what the user and the server wrote over a new start", () =>
    Effect.gen(function* () {
      const baseDir = yield* tempDir;
      const ask: CoordinatorAsk = {
        threadId: ThreadId.make("session"),
        askId: "run-1",
        at: "2026-12-31T10:00:00.000Z",
        state: "raw",
        needsUser: true,
        cards: [],
      };
      const saved = yield* startedOn(
        baseDir,
        Effect.gen(function* () {
          const service = yield* CoordinatorNotes.CoordinatorNotesService;
          yield* service.change({ type: "rule-add", text: "Never on a Friday" });
          const had = yield* service.modify((notes) => [notes.asks.length, withAsk(notes, ask)]);
          assert.strictEqual(had, 0);
          return yield* service.get;
        }),
      );
      assert.strictEqual(saved.revision, 2);
      assert.deepStrictEqual(saved.asks, [ask]);
      assert.deepStrictEqual(
        saved.rules.map(({ text }) => text),
        ["Never on a Friday"],
      );
      assert.deepStrictEqual(yield* startedOn(baseDir, notesNow), saved);
    }),
  );

  it.effect("reads a notebook from before the checks", () =>
    Effect.gen(function* () {
      const baseDir = yield* tempDir;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const {
        checking: _checking,
        checks: _checks,
        strict: _strict,
        ...old
      } = emptyCoordinatorNotes;
      const rules = [
        { id: "one", text: "Never on a Friday", at: "2026-12-30T10:00:00.000Z", off: false },
      ];
      const filePath = yield* startedOn(
        baseDir,
        Effect.map(ServerConfig.ServerConfig, ({ stateDir }) =>
          path.join(stateDir, "coordinator-notes.json"),
        ),
      );
      yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
      yield* fs.writeFileString(filePath, JSON.stringify({ ...old, revision: 7, rules }));
      assert.deepStrictEqual(yield* startedOn(baseDir, notesNow), {
        ...emptyCoordinatorNotes,
        revision: 7,
        rules,
      });
    }),
  );

  it.effect("starts empty on a broken file and keeps it beside the new one", () =>
    Effect.gen(function* () {
      const baseDir = yield* tempDir;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* startedOn(
        baseDir,
        Effect.map(ServerConfig.ServerConfig, (config) => config.stateDir),
      );
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(path.join(stateDir, "coordinator-notes.json"), '{"rules":[');
      // The user may have turned these off, and that is lost with the file.
      assert.deepStrictEqual(yield* startedOn(baseDir, notesNow), {
        ...emptyCoordinatorNotes,
        answers: false,
        checking: { ...emptyCoordinatorNotes.checking, on: false },
      });
      assert.strictEqual(
        yield* fs.readFileString(path.join(stateDir, "coordinator-notes.broken.json")),
        '{"rules":[',
      );
    }),
  );

  it.effect("refuses one rule too many and says what to do", () =>
    Effect.gen(function* () {
      const problem = yield* startedOn(
        yield* tempDir,
        Effect.gen(function* () {
          const service = yield* CoordinatorNotes.CoordinatorNotesService;
          for (let index = 0; index < 60; index++) {
            yield* service.change({ type: "rule-add", text: `Rule ${index}` });
          }
          return yield* Effect.flip(service.change({ type: "rule-add", text: "One more" }));
        }),
      );
      assert.include(problem.message, "at most 60 rules");
    }),
  );
});
