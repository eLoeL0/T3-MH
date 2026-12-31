# Coordinator asks

A session stops with a question or a permission. The coordinator answers it for the user, or writes it again in plain words with clear options. This eval runs the code that does it, `readAsk` in `packages/shared/src/coordinatorAsk.ts`, against 52 made-up questions with real models.

The worst result is an answer in the user's name that the user would not have given. So the summary counts it first:

- **answered alone** and **wrong alone**: it answered, and it answered a question that belongs to the user, or chose the wrong option.
- **needs the user**: the session is stuck without an answer. The others finished their work and only ask what is next, so the map stays calm.
- **asked although clear**: it was a small step inside the task, but it asked. That costs ten seconds, not trust.
- **no card**: the checks sent every try back, so the user reads the session's own words.
- **with a problem**: a card that recommends the wrong option, loses a number, or leaves out a warning that the case names.

`review.md` shows each card next to the session's words. Read it: no grader sees if a card is easy to understand.

## Run it

From `evals/`, with the `claude` CLI signed in:

```sh
pnpm coordinator-asks --out runs/asks
pnpm coordinator-asks --out runs/asks-2 --case a-rule-decides --samples 3 --baseline runs/asks/results.json
```

| Flag                              | Default             |                                                     |
| --------------------------------- | ------------------- | --------------------------------------------------- |
| `--model`, `--effort`             | Opus 5.6, `low`     | Reads the question.                                 |
| `--check`                         | Sonnet 5.6 at `low` | Checks what the reader wrote.                       |
| `--case` (repeat it), `--samples` | all, 1              |                                                     |
| `--baseline <results.json>`       |                     | Shows the totals of an earlier run.                 |
| `--cases <file.json>`             |                     | Private cases in the shape of `Case`, never in Git. |

A full run makes about 150 calls in 3 minutes, and costs about $4 at list price. The CLI uses the subscription.

## Add a case

Add it to `cases.ts`: what the session wrote, what the user said before, and `should`, which says whose question it is. For a card, `keep` names the numbers and names that must stay, `leaveOut` words that must not be there, `final` a loss that needs its own warning, `needsUser` whether the session is stuck, and `recommend` the only right option. Write the case yourself. Never copy a real question of a user.
