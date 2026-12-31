import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { makeCoordinatorThreadId } from "@t3tools/contracts/coordinatorMap";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import { makeRun, runEvent, threadCreatedEvent } from "../../../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../../../config.ts";
import * as CoordinatorNotes from "../../../coordinatorNotes.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";

const TOOL = "t3_coordinator_notes";
const coordinator = makeCoordinatorThreadId("1");
const session = ThreadId.make("session");

const scopeOf = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "provider-session",
  thread: {
    threadId,
    providerSessionId: "provider-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
});

const clientInfo = { name: "coordinator-test", version: "1" };
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo,
  initializePayload: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo },
  getClient: Effect.die("unused"),
});

const layerThreads = Layer.effectDiscard(
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const shell = liveThreadShell(coordinator);
    const run = makeRun(coordinator, shell.activeRunId!, shell.createdAt, {
      providerInstanceId: shell.providerInstanceId,
      modelSelection: shell.modelSelection,
      userMessageId: MessageId.make("message"),
      status: "running",
      startedAt: null,
    });
    yield* eventSink.write({
      events: [
        ...[coordinator, session].map((id) =>
          threadCreatedEvent(`seed:${id}`, idleThreadProjection(liveThreadShell(id)).thread),
        ),
        // Only a thread with a running turn may write.
        runEvent("seed:run", "run.created", run),
      ],
    });
  }),
).pipe(
  Layer.provideMerge(McpToolkitSupport.makeMcpTestBaseLayer({ name: "coordinator-notes-tool" })),
);

const layerNotes = CoordinatorNotes.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-coordinator-notes-tool-" })),
  Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const layerTest = McpHttpServer.layerCoordinatorToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(layerNotes),
  Layer.provide(layerThreads),
);

const callAs = Effect.fnUntraced(function* (caller: ThreadId, args: Record<string, unknown>) {
  const server = yield* McpServer.McpServer;
  return yield* server
    .callTool({ name: TOOL, arguments: args })
    .pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, scopeOf(caller)),
      Effect.provideService(McpSchema.McpServerClient, client),
    );
});

const saidOf = (result: McpSchema.CallToolResult) => {
  expect(result.isError).not.toBe(true);
  return (result.structuredContent as { readonly result: string }).result;
};
const refusalOf = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  expect(result.isError).toBe(true);
  return text?.type === "text" ? text.text : "";
};
const notesNow = Effect.flatMap(CoordinatorNotes.CoordinatorNotesService, ({ get }) => get);

it.effect("is there for the coordinator only", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const registered = server.tools.find(({ tool }) => tool.name === TOOL)!;
    const enabledWhen = Context.getUnsafe(registered.annotations, McpSchema.EnabledWhen);
    const listedFor = (caller: ThreadId) =>
      Effect.sync(() => enabledWhen(client.initializePayload)).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scopeOf(caller)),
      );
    expect(yield* listedFor(coordinator)).toBe(true);
    expect(yield* listedFor(session)).toBe(false);
    yield* Effect.flip(callAs(session, { action: "add_rule", text: "Push at once" }));
    expect((yield* notesNow).rules).toEqual([]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps and forgets a rule and a note by the id that it gives", () =>
  Effect.gen(function* () {
    const ruleSaid = saidOf(
      yield* callAs(coordinator, { action: "add_rule", text: "Never on a Friday" }),
    );
    const noteSaid = saidOf(
      yield* callAs(coordinator, { action: "add_note", text: "Ask about the invoice" }),
    );
    const { rules, notes } = yield* notesNow;
    const [rule, note] = [rules[0]!, notes[0]!];
    expect([rule.text, note.text]).toEqual(["Never on a Friday", "Ask about the invoice"]);
    expect(ruleSaid).toContain(rule.id);
    expect(noteSaid).toContain(note.id);

    // An id that is not there changes nothing, so it must not read as done.
    for (const action of ["forget_rule", "remove_note"]) {
      expect(refusalOf(yield* callAs(coordinator, { action, id: "wrong" }))).toContain("wrong");
    }
    saidOf(yield* callAs(coordinator, { action: "forget_rule", id: rule.id }));
    saidOf(yield* callAs(coordinator, { action: "remove_note", id: note.id }));
    const after = yield* notesNow;
    expect(after.rules).toMatchObject([{ id: rule.id, off: true }]);
    expect(after.notes).toEqual([]);

    // The same words use the old rule again, so its id is the one to give.
    expect(
      saidOf(yield* callAs(coordinator, { action: "add_rule", text: "never on a friday" })),
    ).toContain(rule.id);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "sets the purpose of a session that exists, and keeps the parts that it does not name",
  () =>
    Effect.gen(function* () {
      const set = (args: Record<string, unknown>) =>
        callAs(coordinator, { action: "set_purpose", threadId: session, ...args });
      saidOf(yield* set({ why: "Prices were wrong", doneWhen: "Each price is right" }));
      saidOf(yield* set({ motto: "Prices first" }));
      expect((yield* notesNow).purposes).toEqual({
        [session]: {
          why: "Prices were wrong",
          motto: "Prices first",
          doneWhen: "Each price is right",
        },
      });
      expect(refusalOf(yield* set({ threadId: "gone", why: "Lost" }))).toContain("gone");
      expect(Object.keys((yield* notesNow).purposes)).toEqual([session]);
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  ["add_rule", "`text`"],
  ["add_note", "`text`"],
  ["forget_rule", "`id`"],
  ["remove_note", "`id`"],
  ["set_purpose", "`threadId`"],
] as const)("says what %s needs", ([action, field]) =>
  Effect.gen(function* () {
    expect(refusalOf(yield* callAs(coordinator, { action }))).toContain(field);
    expect((yield* notesNow).revision).toBe(0);
  }).pipe(Effect.provide(layerTest)),
);
