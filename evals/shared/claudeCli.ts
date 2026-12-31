import { toJsonSchemaObject } from "@t3tools/provider-core/server/textGenerationUtils";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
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

/** One structured answer from the signed-in `claude` CLI, without tools. */
export const callClaude = Effect.fn("evals.callClaude")(function* <S extends Schema.Top>(request: {
  readonly cwd: string;
  readonly model: string;
  readonly effort: string;
  readonly prompt: string;
  readonly outputSchema: S;
}) {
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
        `--model=${request.model}`,
        `--effort=${request.effort}`,
        `--json-schema=${yield* encodeJson(toJsonSchemaObject(request.outputSchema))}`,
      ],
      { cwd: request.cwd, stdin: Stream.make(request.prompt).pipe(Stream.encodeText) },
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
