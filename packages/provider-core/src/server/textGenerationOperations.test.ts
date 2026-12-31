import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { decodeJsonReply, fromRunner } from "./textGenerationOperations.ts";

const cleanupPromptSentBy = (options?: { readonly enforcesOutputSchema?: boolean }) => {
  let prompt = "";
  const textGeneration = fromRunner(
    "test",
    (request) => {
      prompt = request.prompt;
      return decodeJsonReply(request, "test", '{"transcription":"Hello world."}');
    },
    options,
  );
  return textGeneration
    .generateTranscriptionPostProcessing({
      cwd: "/",
      prompt: "Clean up the transcript.",
      modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
    })
    .pipe(
      Effect.map(() => prompt),
      Effect.runPromise,
    );
};

describe("generateTranscriptionPostProcessing", () => {
  it("asks prompt-only runners for the JSON reply they decode", async () => {
    expect(await cleanupPromptSentBy()).toContain(
      'Return only a JSON object with a single "transcription"',
    );
  });

  it("does not ask for JSON when the runner enforces the output schema", async () => {
    expect(await cleanupPromptSentBy({ enforcesOutputSchema: true })).toBe(
      "Clean up the transcript.",
    );
  });
});

describe("generateStructuredAnswer", () => {
  const answerFrom = (reply: string, options?: { readonly enforcesOutputSchema?: boolean }) => {
    let prompt = "";
    return fromRunner(
      "test",
      (request) => {
        prompt = request.prompt;
        return decodeJsonReply(request, "test", reply);
      },
      options,
    )
      .generateStructuredAnswer({
        cwd: "/",
        prompt: "Which day?",
        outputSchema: Schema.Struct({ weekday: Schema.Literals(["monday", "friday"]) }),
        modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
      })
      .pipe(
        Effect.map(({ weekday }) => ({ weekday, prompt })),
        Effect.runPromise,
      );
  };

  it("gives a prompt-only runner the schema to answer in", async () => {
    const { weekday, prompt } = await answerFrom('{"weekday":"friday"}');
    expect(weekday).toBe("friday");
    expect(prompt).toMatch(/^Which day\?\n\nReturn only a JSON object[^]*"weekday"[^]*"monday"/);
  });

  it("sends the prompt as it is when the runner enforces the schema", async () => {
    const { prompt } = await answerFrom('{"weekday":"monday"}', { enforcesOutputSchema: true });
    expect(prompt).toBe("Which day?");
  });

  it("refuses an answer outside the schema", async () => {
    await expect(answerFrom('{"weekday":"someday"}')).rejects.toThrow(/invalid structured output/);
  });
});
