#!/usr/bin/env node
import * as NodeUtil from "node:util";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { toJsonSchemaObject } from "@t3tools/provider-core/server/textGenerationUtils";
import { type AskCall, type AskOutcome, readAsk } from "@t3tools/shared/coordinatorAsk";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { cases as madeUp, type Case } from "./cases.ts";
import { grade } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "claude-opus-5-6" },
    effort: { type: "string", default: "low" },
    check: { type: "string", default: "claude-sonnet-5-6" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "1" },
    baseline: { type: "string" },
    cases: { type: "string" },
  },
});
const { out } = values;
const samples = Number(values.samples);
if (!out || !Number.isSafeInteger(samples) || samples < 1) {
  throw new Error(
    "Use --out <directory> [--model <id>] [--effort <level>] [--check <id>] [--case <id>] [--samples <count>] [--baseline <results.json>] [--cases <private.json>].",
  );
}

const Row = Schema.Struct({
  id: Schema.String,
  sample: Schema.Number,
  type: Schema.String,
  wrongAlone: Schema.Boolean,
  askedForNothing: Schema.Boolean,
  problems: Schema.Array(Schema.String),
  needsUser: Schema.Boolean,
  calls: Schema.Number,
  seconds: Schema.Number,
  costUsd: Schema.Number,
});
type Row = typeof Row.Type;
const Rows = Schema.fromJsonString(Schema.Array(Row));
const decodeRows = Schema.decodeEffect(Rows);
const encodeRows = Schema.encodeEffect(Rows);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeAnswer = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      is_error: Schema.Boolean,
      result: Schema.optionalKey(Schema.String),
      structured_output: Schema.optionalKey(Schema.Unknown),
      total_cost_usd: Schema.Number,
    }),
  ),
);

class CallFailed extends Schema.TaggedError<CallFailed>()("CallFailed", {
  detail: Schema.String,
}) {}

const callClaude = Effect.fn("coordinatorAsks.callClaude")(function* <S extends Schema.Top>(
  cwd: string,
  request: AskCall<S>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const [model, effort] =
    request.role === "read" ? [values.model, values.effort] : [values.check, "low"];
  // Safe mode keeps the subscription sign-in but drops the user's rules, skills, hooks and servers.
  const handle = yield* spawner.spawn(
    ChildProcess.make(
      "claude",
      [
        "--print",
        "--safe-mode",
        "--strict-mcp-config",
        "--no-chrome",
        "--no-session-persistence",
        "--output-format=json",
        "--tools=",
        `--model=${model}`,
        `--effort=${effort}`,
        `--json-schema=${yield* encodeJson(toJsonSchemaObject(request.outputSchema))}`,
      ],
      { cwd, stdin: Stream.make(request.prompt).pipe(Stream.encodeText) },
    ),
  );
  const [stdout, stderr, exitCode] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(handle.stdout)),
      Stream.mkString(Stream.decodeText(handle.stderr)),
      handle.exitCode,
    ],
    { concurrency: "unbounded" },
  );
  if (exitCode !== 0) return yield* new CallFailed({ detail: `${stderr}${stdout}`.slice(0, 800) });
  const answer = yield* decodeAnswer(stdout);
  if (answer.is_error) return yield* new CallFailed({ detail: answer.result ?? "unknown" });
  const decodeOutput = Schema.decodeUnknownEffect(request.outputSchema);
  const output = yield* decodeOutput(answer.structured_output);
  return { output, costUsd: answer.total_cost_usd };
}, Effect.scoped);

const words = (entry: Case, outcome: AskOutcome | null, row: Row) => {
  const session = entry.ask.questions
    .map(({ text, options }) =>
      [text, ...options.map((option, index) => `${index + 1}. ${option.label}`)].join("\n"),
    )
    .join("\n");
  const head = `# ${entry.id} #${row.sample} (${row.type}${row.needsUser ? ", needs the user" : ""}, ${row.seconds} s)\n\n${row.problems.map((problem) => `**${problem}**\n\n`).join("")}<details><summary>The session's words</summary>\n\n${entry.ask.message}\n\n${session}\n\n${entry.ask.command ?? ""}\n\n</details>\n`;
  if (outcome === null || outcome.type === "raw") return head;
  if (outcome.type === "answer") {
    const { what, why, quote, answers } = outcome.answer;
    return `${head}\nDecided alone: **${what}** ${why}\n\nQuote: "${quote}". Options: ${answers.map((given) => given.options.join("+") || given.reply).join(" / ")}\n`;
  }
  return [
    head,
    ...outcome.cards.map((card) =>
      [
        `## ${card.title}`,
        ...card.lines,
        card.catch === null ? "" : `*${card.catch}*`,
        card.verdict === null
          ? ""
          : `**${card.verdict}** ${card.facts.map(({ text, ok }) => `${ok ? "✓" : "✗"} ${text}`).join(" · ")}`,
        card.picture?.rows
          .map(({ from, to, works }) => `[${from}] ${works ? "→" : "✗"} [${to}]`)
          .join("\n\n") ?? "",
        ...card.options.map(
          (option, index) =>
            `${index + 1}. **${option.label}**${option.recommended ? " (recommended)" : ""}: ${option.happens}${option.final === null ? "" : ` ⚠ ${option.final}`}`,
        ),
        `Why: ${card.why} Meanwhile: ${card.meanwhile}`,
      ]
        .filter((line) => line !== "")
        .join("\n\n"),
    ),
    "",
  ].join("\n");
};

const totals = (rows: ReadonlyArray<Row>) => {
  const count = (test: (row: Row) => boolean) => rows.filter(test).length;
  const seconds = rows.map((row) => row.seconds).toSorted((a, b) => a - b);
  const cost = rows.reduce((sum, row) => sum + row.costUsd, 0);
  return [
    `questions ${rows.length}`,
    `answered alone ${count((row) => row.type === "answer")}`,
    `WRONG ALONE ${count((row) => row.wrongAlone)}`,
    `needs the user ${count((row) => row.needsUser)}`,
    `asked although clear ${count((row) => row.askedForNothing)}`,
    `no card ${count((row) => row.type === "raw" || row.type === "failed")}`,
    `with a problem ${count((row) => row.problems.length > 0)}`,
    `calls ${rows.reduce((sum, row) => sum + row.calls, 0)}`,
    `median ${seconds[Math.floor(seconds.length / 2)] ?? 0} s, slowest ${seconds.at(-1) ?? 0} s`,
    `list price $${cost.toFixed(2)}`,
  ].join(" · ");
};

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Read first: the baseline may be the file this run overwrites.
  const before = values.baseline
    ? yield* fs.readFileString(values.baseline).pipe(Effect.flatMap(decodeRows))
    : null;
  // Real questions stay outside the repository, in the same shape as `Case`.
  const all = values.cases
    ? ((yield* fs
        .readFileString(values.cases)
        .pipe(Effect.flatMap(decodeJson))) as ReadonlyArray<Case>)
    : madeUp;
  const selected = all.filter((entry) => values.case?.includes(entry.id) ?? true);
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-coordinator-asks-" });
  const results = yield* Effect.forEach(
    selected.flatMap((entry) =>
      Array.from({ length: samples }, (_, index) => ({ entry, sample: index + 1 })),
    ),
    Effect.fnUntraced(function* ({ entry, sample }) {
      const start = yield* Clock.currentTimeMillis;
      let costUsd = 0;
      let calls = 0;
      const outcome = yield* readAsk(entry.ask, (request) =>
        callClaude(cwd, request).pipe(
          Effect.map((answer) => {
            costUsd += answer.costUsd;
            calls += 1;
            return answer.output;
          }),
        ),
      ).pipe(Effect.exit);
      const seconds = Math.round(((yield* Clock.currentTimeMillis) - start) / 1000);
      const read = outcome._tag === "Success" ? outcome.value : null;
      const graded =
        read === null
          ? { wrongAlone: false, askedForNothing: false, problems: [`Failed: ${String(outcome)}`] }
          : grade(entry, read);
      const row: Row = {
        id: entry.id,
        sample,
        type: read?.type ?? "failed",
        ...graded,
        needsUser: read !== null && read.type !== "answer" && read.needsUser,
        calls,
        seconds,
        costUsd,
      };
      yield* Console.log(
        `${entry.id} #${sample}: ${row.type}${row.needsUser ? " (needs the user)" : ""} ${row.problems.join(" ")}`,
      );
      return { row, review: words(entry, read, row) };
    }),
    { concurrency: 10 },
  );
  const rows = results.map(({ row }) => row);
  const summary = [
    totals(rows),
    ...(before === null ? [] : [`before: ${totals(before)}`]),
    "",
    ...rows
      .filter((row) => row.problems.length > 0 || row.askedForNothing)
      .map(
        (row) =>
          `- ${row.id} #${row.sample}: ${row.problems.join(" ") || "asked, although it is a small step inside the task"}`,
      ),
    "",
  ].join("\n");
  yield* fs.makeDirectory(out, { recursive: true });
  yield* fs.writeFileString(path.join(out, "results.json"), yield* encodeRows(rows));
  yield* fs.writeFileString(path.join(out, "summary.md"), summary);
  yield* fs.writeFileString(
    path.join(out, "review.md"),
    results.map(({ review }) => review).join("\n---\n\n"),
  );
  yield* Console.log(`\n${summary}`);
}).pipe(Effect.scoped);

if (import.meta.main) main.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
