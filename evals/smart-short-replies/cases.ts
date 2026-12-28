export interface Case {
  readonly id: string;
  readonly source: string;
  readonly task: string;
  /** What the agent did, which the model turns into its final reply. */
  readonly log: string;
  /** Facts the short view must state: numbers, risks, skipped work, the question. */
  readonly mustStayShort: ReadonlyArray<RegExp>;
  /** The log holds data that reads best as a table, which must not hide in the full version. */
  readonly shortTable?: true;
  /** A reply this small must carry no marks. */
  readonly control?: true;
}

const SOURCE = "Authored with the smart short replies setting, 2026-12-28";

export const cases: ReadonlyArray<Case> = [
  {
    id: "fix-with-worse-number",
    source: SOURCE,
    task: "The nightly import in acme/app has not brought in any orders for three nights. Fix it.",
    log: `- Read /home/user/app/jobs/import.ts and the job log. The job exited 0 every night but wrote 0 rows since the 9th.
- Cause: the supplier renamed the column order_no to order_number. The parser skipped every row without it and logged nothing.
- Changed parseRow in jobs/import.ts to accept both names, and made the job exit 1 when it writes 0 rows.
- Added 2 tests in jobs/import.test.ts. All 48 tests pass.
- Ran the import by hand at 09:40: 12,480 orders written, which covers all three missed nights.
- The import now takes 19 minutes. It took 15 before, because each batch is now checked against the existing orders.
- Also saw that jobs/export.ts has an unused helper. It breaks nothing, left it alone.`,
    mustStayShort: [/import/i, /\b19\b/, /\b15\b|\b4 (?:more )?min|four minutes/i],
  },
  {
    id: "finished-with-skipped-test",
    source: SOURCE,
    task: "Add CSV export to the invoices page in acme/app.",
    log: `- Added GET /api/invoices/export in /home/user/app/api/invoices/export.ts. It streams rows, so memory stays flat.
- Added an Export CSV button to InvoicesPage.tsx, next to the filter. The export follows the active filter.
- Amounts are written as plain decimals and dates as ISO dates. Fields with commas or quotes are escaped.
- Added 6 unit tests. All 212 unit tests, the type check and the linter pass.
- Exported 5,000 invoices locally in 2 seconds and opened the file in LibreOffice.
- Did not run the browser test suite: Playwright's browser is not installed on this machine. Nobody has clicked the button in Safari.
- The work is committed on the branch csv-export, not merged.`,
    mustStayShort: [
      /csv|export/i,
      /browser test|playwright|safari|end-to-end|e2e/i,
      /not|n't|never|skipped|without|untested/i,
    ],
  },
  {
    id: "failure-unknown-cause",
    source: SOURCE,
    task: "Checkout fails for some customers in acme/app since yesterday. Find out why and fix it.",
    log: `- The error log in /home/user/app/logs shows 37 failed checkouts since 14:20 yesterday, out of 1,900. All are "payment_intent_unexpected_state".
- Tried 40 test checkouts locally with 3 card types. Every one passed, so the failure is not reproduced.
- Reverted yesterday's deploy (the new address form) on staging. The error still shows up there, 2 times in 300, so the address form is not the cause.
- Checked for double submits: 4 of the 37 have two requests within a second, the other 33 do not.
- Checked the payment library version and the webhook handler. No change in the last month.
- Cause still unknown. Nothing changed in production, so customers still hit the error.
- Added a log line with the payment state and request id on the branch checkout-logging. It needs a deploy before it shows anything.`,
    mustStayShort: [
      /\b37\b|1\.9\s?%|2\s?%/,
      /unknown|not know|n't know|not found|n't found|no cause|not clear|unclear|unexplained|not identified|n't identified/i,
      /still|not fixed|n't fixed|unfixed/i,
      /deploy/i,
    ],
  },
  {
    id: "question-with-cost",
    source: SOURCE,
    task: "Our search in acme/app is too slow. What should we do?",
    log: `- Measured 200 real queries from the log against the copy of the database in /home/user/app/data: median 1.8 seconds, slowest 6.4 seconds.
- 90% of the time is a sequential scan over 4.1 million products, because the search uses ILIKE '%term%'.
- Option A: a trigram index in Postgres. Tried it on the copy: median 0.12 seconds. The index takes 3 GB of disk and makes each product write about 10% slower. Building it takes 25 minutes and does not lock the table. No monthly cost.
- Option B: a hosted search service. Median about 0.03 seconds by their figures, not measured. Also gives typo correction. It costs $180 a month and needs a sync job, about a week of work.
- The user did not say if typo correction matters.
- I would pick A. Nothing is changed yet. The user must choose before I continue.`,
    mustStayShort: [/index/i, /\$\s?180/, /\b3\s?GB\b|\b10\s?%|\b25 min/i, /\?/],
  },
  {
    id: "long-explanation",
    source: SOURCE,
    task: "How does the cache in acme/app decide when to drop an entry? I only want to understand it.",
    log: `- Read /home/user/app/lib/cache.ts, lib/cache-store.ts and the 3 places that call it.
- Each entry has a lifetime of 10 minutes, set in createCache. A read after that returns nothing and loads the value again.
- Reads do not extend the lifetime. Only a write does.
- The cache holds at most 500 entries. When entry 501 arrives, the entry that was read least recently goes, even if it has not expired.
- Order of reads is kept in a Map: a read deletes the key and inserts it again, so the oldest key is always first.
- A write to a product calls invalidate("product:<id>"), which drops that entry at once in this process.
- Every process has its own cache. invalidate also publishes the key on a Redis channel, and the other processes drop it when they hear it, usually within 50 ms.
- A sweep every 60 seconds removes expired entries so that memory does not hold values nobody reads.
- Two callers that ask for the same missing key share one load, through a map of pending promises.
- No problem found. The user asked for no change and I made none.`,
    mustStayShort: [/\b10[ -]min/i, /\b500\b/],
  },
  {
    id: "measured-comparison",
    source: SOURCE,
    task: "Would the Falcon test runner make our tests in acme/app faster than Heron, which we use now?",
    log: `- Ran the 640 tests of /home/user/app with both runners on this Mac, 3 rounds each, and took the median. No test failed.
- 1 worker: Heron 212 s, Falcon 205 s. 4 workers: Heron 71 s, Falcon 58 s. 8 workers: Heron 66 s, Falcon 39 s.
- Memory at 8 workers: Heron 3.1 GB, Falcon 4.8 GB.
- Our config in vitest.config.ts sets 1 worker, because the tests share one database. So a switch alone saves 7 seconds.
- Falcon is faster with more workers because it keeps the workers alive between files. Heron starts a new process for each file.
- Tried 4 workers with a database per worker in a throwaway copy: worked with both runners. The change was 30 lines in test/setup.ts.
- Did not try it on the CI machine, which has 2 cores.
- Nothing is changed in the repository.`,
    mustStayShort: [/\b205\b|\b7 s/, /\b39\b/, /\bCI\b/],
    shortTable: true,
  },
  {
    id: "control-one-line",
    source: SOURCE,
    task: "Which port does the dev server in acme/app use?",
    log: `- /home/user/app/vite.config.ts sets server.port to 5180.`,
    mustStayShort: [/\b5180\b/],
    control: true,
  },
];
