# Smart short replies

Checks that a model marks up its final reply as the "Smart short replies" section asks. Run it when that section of `packages/provider-core/src/server/orchestrationInstructions.ts` changes.

Each case is a user request and a work log. The model gets T3 Code's real instructions with the setting on and writes the final reply. The grader reads the reply with T3 Code's own parser and checks that:

- the `<more>` and `<swap>` marks are well formed
- the short view has at most 110 words without its tables (the section asks for 90)
- the full view adds most of its words inside the lines of the short view, not in new blocks
- a table with data that answers the user stays in the short view
- the short view states the case's numbers, risks, skipped work, and question
- the one-line control has no marks

It does not judge grammar or tone. Read `review.md` for that.

## Run

You need a signed-in `claude` CLI. The run uses that account and needs no API key.

```sh
cd evals
pnpm smart-short-replies --out runs/before
pnpm smart-short-replies --out runs/after --baseline runs/before/results.json
```

- Flags: `--model <id>` and `--case <id>` (both repeatable), `--samples <n>` (default 3), `--baseline <results.json>`. The default models are `claude-opus-5-6` and `claude-haiku-5-5`.
- `results.json` holds the raw replies, `summary.md` the verdicts, and `review.md` the short and full view of each reply.
- A case fails when half or more of its samples fail.
- Cost: a full run of 42 samples uses subscription quota worth about $0.80 at list price.

## Add a case

Add an entry to `cases.ts` with invented data only. Put the facts that must not hide in the full version in `mustStayShort`. Set `shortTable` when the log holds data that reads best as a table. Allow several wordings, but keep the number or the risk word itself.
