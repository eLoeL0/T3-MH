#!/usr/bin/env node
import * as NodeUtil from "node:util";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { t3CodeOrchestrationInstructions } from "@t3tools/provider-core/server/orchestrationInstructions";
import { cutReplyDetail } from "@t3tools/shared/replyTags";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { cases, type Case } from "./cases.ts";
import { countWords, grade, shortText } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", multiple: true },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "3" },
    baseline: { type: "string" },
  },
});
const { out, baseline } = values;
const models = values.model ?? ["claude-opus-5-6", "claude-haiku-5-5"];
const samples = Number(values.samples);
const selected = cases.filter((entry) => values.case?.includes(entry.id) ?? true);
if (!out || selected.length === 0 || !Number.isSafeInteger(samples) || samples < 1) {
  throw new Error(
    "Use --out <directory> [--model <id>] [--case <id>] [--samples <count>] [--baseline <results.json>].",
  );
}

const Rows = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      model: Schema.String,
      sample: Schema.Number,
      reply: Schema.String,
      problems: Schema.Array(Schema.String),
      costUsd: Schema.Number,
    }),
  ),
);
type Row = (typeof Rows.Type)[number];
const decodeRows = Schema.decodeEffect(Rows);
const encodeRows = Schema.encodeEffect(Rows);
const decodeAnswer = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.String,
      is_error: Schema.Boolean,
      total_cost_usd: Schema.Number,
    }),
  ),
);

const instructions = t3CodeOrchestrationInstructions({ smartShortReplies: true });

const prompt = (entry: Case) => `The user asked:

${entry.task}

You have finished working. This is your work log, which the user has not seen:

${entry.log}

Write your final reply to the user now. Reply with that message only.`;

const ask = Effect.fn("smartShortReplies.ask")(function* (cwd: string, entry: Case, model: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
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
        `--append-system-prompt=${instructions}`,
      ],
      { cwd, stdin: Stream.make(prompt(entry)).pipe(Stream.encodeText) },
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
  if (exitCode !== 0) return yield* Effect.die(new Error(`claude exited: ${stderr}${stdout}`));
  const answer = yield* decodeAnswer(stdout);
  if (answer.is_error) return yield* Effect.die(new Error(`claude failed: ${answer.result}`));
  return answer;
}, Effect.scoped);

/** Half or more of a case's samples failing is the case failing. */
const verdict = (rows: ReadonlyArray<Row>, model: string, id: string) => {
  const own = rows.filter((row) => row.model === model && row.id === id);
  if (own.length === 0) return "not run";
  const passed = own.filter((row) => row.problems.length === 0).length;
  return `${passed * 2 > own.length ? "pass" : "FAIL"} ${passed}/${own.length}`;
};

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Read first: the baseline may be the file this run overwrites.
  const before = baseline
    ? yield* fs.readFileString(baseline).pipe(Effect.flatMap(decodeRows))
    : [];
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-smart-short-eval-" });
  const rows = yield* Effect.forEach(
    models.flatMap((model) =>
      selected.flatMap((entry) =>
        Array.from({ length: samples }, (_, index) => ({ model, entry, sample: index + 1 })),
      ),
    ),
    ({ model, entry, sample }) =>
      ask(cwd, entry, model).pipe(
        Effect.map((answer) => ({
          id: entry.id,
          model,
          sample,
          reply: answer.result,
          problems: grade(answer.result, entry),
          costUsd: answer.total_cost_usd,
        })),
        Effect.catchCause((cause) =>
          Effect.succeed({
            id: entry.id,
            model,
            sample,
            reply: "",
            problems: [`The sample did not run: ${String(cause)}`],
            costUsd: 0,
          }),
        ),
      ),
    { concurrency: 3 },
  );
  const table = models.flatMap((model) =>
    selected.map(
      ({ id }) =>
        `| ${model} | ${id} | ${verdict(rows, model, id)} | ${baseline ? verdict(before, model, id) : ""} |`,
    ),
  );
  const cost = rows.reduce((sum, row) => sum + row.costUsd, 0);
  const summary = [
    "| model | case | result | baseline |",
    "|---|---|---|---|",
    ...table,
    "",
    `List price: $${cost.toFixed(3)}`,
    ...rows
      .filter((row) => row.problems.length > 0)
      .map((row) => `- ${row.model} ${row.id} #${row.sample}: ${row.problems.join("; ")}`),
    "",
  ].join("\n");
  const review = rows.map(
    (row) =>
      `# ${row.model} ${row.id} #${row.sample}\n\n## Short, ${countWords(shortText(row.reply))} words\n\n${cutReplyDetail(row.reply, "short")}\n\n## Full\n\n${cutReplyDetail(row.reply, "long")}\n`,
  );
  yield* fs.makeDirectory(out, { recursive: true });
  yield* fs.writeFileString(path.join(out, "results.json"), yield* encodeRows(rows));
  yield* fs.writeFileString(path.join(out, "summary.md"), summary);
  yield* fs.writeFileString(path.join(out, "review.md"), review.join("\n"));
  yield* Console.log(summary);
}).pipe(Effect.scoped);

if (import.meta.main) main.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
