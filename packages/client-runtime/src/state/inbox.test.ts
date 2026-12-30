import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadInboxSummary } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { inboxOptionReply, parseAgentReport } from "@t3tools/shared/inbox";
import {
  buildInboxView,
  inboxTaskTitle,
  runFilesChanged,
  splitInboxTaskList,
  type InboxThreadStatus,
  type InboxView,
} from "./inbox.ts";
import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { ignoreSeenReportAt } from "./threadSettled.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";

const NOW = Date.parse("2026-06-20T12:00:00.000Z");
const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");

function inbox(
  overrides: Partial<OrchestrationV2ThreadInboxSummary> = {},
): OrchestrationV2ThreadInboxSummary {
  return {
    priority: null,
    filedAt: null,
    held: false,
    holdError: null,
    startNow: false,
    ...overrides,
  };
}

function run(completedAt: string, status: "completed" | "failed" = "completed") {
  return {
    runId: RunId.make(`run-${completedAt}`),
    status,
    requestedAt: completedAt,
    startedAt: completedAt,
    completedAt,
    assistantMessageId: null,
  };
}

function shell(
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
  environmentId: EnvironmentId = envA,
): EnvironmentThreadShell {
  return {
    ...presentThreadShell(environmentId, v2ThreadShell),
    id: ThreadId.make(id),
    latestRun: run("2026-06-20T10:00:00.000Z"),
    lastVisitedAt: "2026-06-20T11:00:00.000Z",
    ...overrides,
  };
}

function view(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  statuses: Record<string, InboxThreadStatus> = {},
  projectOrder: Record<string, ReadonlyArray<string>> = {},
): InboxView {
  return buildInboxView({
    threads,
    statusOf: (thread) => statuses[thread.id] ?? null,
    projectOrderByEnvironment: new Map(Object.entries(projectOrder)),
    now: NOW,
  });
}

const ids = (rows: InboxView[keyof InboxView]) => rows.map((row) => row.thread.id);
const where = (result: InboxView, id: string) =>
  (Object.keys(result) as Array<keyof InboxView>).find((tab) =>
    result[tab].some((row) => row.thread.id === id),
  ) ?? null;

const future = "2026-06-21T00:00:00.000Z";

describe("buildInboxView membership", () => {
  it("excludes archived, deleted, subagent children and runless threads that are not held", () => {
    const result = view(
      [
        shell("archived", { archivedAt: "2026-06-20T00:00:00.000Z" }),
        shell("deleted", { deletedAt: "2026-06-20T00:00:00.000Z" }),
        shell("child", {
          lineage: {
            rootThreadId: ThreadId.make("root"),
            parentThreadId: ThreadId.make("root"),
            relationshipToParent: "subagent",
          },
        }),
        shell("empty", { latestRun: null }),
      ],
      { archived: "approval", deleted: "approval", child: "approval", empty: "approval" },
    );
    expect(result).toEqual({ needsYou: [], inProgress: [], later: [], done: [] });
  });

  it("puts requests for the user in needs-you even when snoozed or settled", () => {
    const result = view(
      [
        shell("approval", { snoozedUntil: future, snoozedAt: "2026-06-20T00:00:00.000Z" }),
        shell("input", { settledOverride: "settled" }),
        shell("guest", { inbox: inbox({ held: true }) }),
      ],
      { approval: "approval", input: "input", guest: "guest" },
    );
    expect(result.needsYou.map((row) => [row.thread.id, row.reason])).toEqual(
      expect.arrayContaining([
        ["approval", "approval"],
        ["input", "input"],
        ["guest", "guest"],
      ]),
    );
  });

  it("places held tasks: hold error, snoozed, settled, else queued", () => {
    const held = (overrides: Partial<OrchestrationV2ThreadInboxSummary> = {}) =>
      inbox({ held: true, filedAt: "2026-06-20T09:00:00.000Z", ...overrides });
    const result = view(
      [
        shell("error", {
          latestRun: null,
          inbox: held({ holdError: "no worktree" }),
          snoozedUntil: future,
        }),
        shell("snoozed", { latestRun: null, inbox: held(), snoozedUntil: future }),
        shell("settled", { latestRun: null, inbox: held(), settledOverride: "settled" }),
        shell("queued", { latestRun: null, inbox: held() }),
      ],
      { queued: "working" },
    );
    expect(result.needsYou.map((row) => [row.thread.id, row.reason])).toEqual([
      ["error", "start-failed"],
    ]);
    expect(ids(result.later)).toEqual(["snoozed"]);
    expect(ids(result.done)).toEqual(["settled"]);
    expect(
      result.inProgress.map((row) => [row.thread.id, row.activity, row.queuePosition]),
    ).toEqual([["queued", "queued", 1]]);
  });

  it("never puts a working thread in needs-you, even when filed", () => {
    const result = view(
      [
        shell("working", { inbox: inbox({ filedAt: "2026-06-20T09:00:00.000Z" }) }),
        shell("connecting"),
        shell("waiting"),
      ],
      { working: "working", connecting: "connecting", waiting: "waiting" },
    );
    expect(result.needsYou).toEqual([]);
    expect(result.inProgress.map((row) => [row.thread.id, row.activity])).toEqual(
      expect.arrayContaining([
        ["working", "working"],
        ["connecting", "connecting"],
        ["waiting", "waiting"],
      ]),
    );
  });

  it("puts snoozed threads in later and settled threads in done before attention reasons", () => {
    const result = view(
      [
        shell("snoozed", { snoozedUntil: future }),
        shell("settled", { settledOverride: "settled" }),
      ],
      { snoozed: "failed", settled: "completed" },
    );
    expect(ids(result.later)).toEqual(["snoozed"]);
    expect(ids(result.done)).toEqual(["settled"]);
  });

  it("puts failed, limited, plan and completed threads in needs-you", () => {
    const result = view([shell("failed"), shell("limited"), shell("plan"), shell("completed")], {
      failed: "failed",
      limited: "limited",
      plan: "plan",
      completed: "completed",
    });
    expect(Object.fromEntries(result.needsYou.map((row) => [row.thread.id, row.reason]))).toEqual({
      failed: "failed",
      limited: "limited",
      plan: "plan",
      completed: "completed",
    });
  });

  it("keeps seen idle threads in needs-you until they are settled", () => {
    const filed = inbox({ filedAt: "2026-06-20T09:00:00.000Z" });
    const result = view([
      shell("finished", { inbox: filed }),
      shell("broke", {
        inbox: filed,
        latestRun: run("2026-06-20T10:00:00.000Z", "failed"),
      }),
      shell("idle"),
      shell("done", { settledOverride: "settled" }),
    ]);
    expect(result.needsYou.map((row) => [row.thread.id, row.reason, row.filed])).toEqual(
      expect.arrayContaining([
        ["finished", "finished", true],
        ["broke", "failed", true],
        ["idle", "finished", false],
      ]),
    );
    expect(where(result, "done")).toBe("done");
  });

  it("marks a row unread when its latest run completed after the last visit", () => {
    const result = view(
      [
        shell("seen"),
        shell("unseen", { lastVisitedAt: "2026-06-20T09:00:00.000Z" }),
        shell("never", { lastVisitedAt: null }),
      ],
      { seen: "completed", unseen: "completed", never: "completed" },
    );
    expect(Object.fromEntries(result.needsYou.map((row) => [row.thread.id, row.unread]))).toEqual({
      seen: false,
      unseen: true,
      never: true,
    });
  });

  describe("ignored threads", () => {
    const at = "2026-06-20T00:00:00.000Z";
    const later = "2026-06-20T01:00:00.000Z";
    const report = (time: string) => ({ headline: null, line: "x", at: time });
    const failedRuntime = (base: EnvironmentThreadShell, updatedAt: string) => ({
      status: "failed" as const,
      activeRunId: null,
      providerInstanceId: base.providerInstanceId,
      providerName: null,
      lastError: "boom",
      updatedAt,
    });
    const failedAt = (id: string, failed: string) => {
      const base = shell(id, {
        ignoredAt: at,
        latestReport: report(at),
        latestRun: run(failed, "failed"),
      });
      return { ...base, runtime: failedRuntime(base, failed) };
    };

    it("hides an ignored thread in later until a newer report or a failure", () => {
      const result = view(
        [
          shell("quiet", { ignoredAt: at, latestReport: report(at) }),
          shell("waking", { ignoredAt: at, latestReport: report(at) }),
          shell("replied", { ignoredAt: at, latestReport: report(later) }),
          shell("asks", { ignoredAt: at, latestReport: report(at), hasPendingUserInput: true }),
          shell("guest", { ignoredAt: at, latestReport: report(at), pendingGuestMessageCount: 1 }),
          failedAt("failed", later),
        ],
        {
          quiet: "completed",
          waking: "working",
          replied: "completed",
          asks: "input",
          guest: "guest",
          failed: "failed",
        },
      );
      expect(ids(result.later)).toEqual(["quiet", "waking"]);
      expect(ids(result.needsYou)).toEqual(
        expect.arrayContaining(["replied", "asks", "guest", "failed"]),
      );
    });

    it("compares times by value and keeps a thread with no report ignored", () => {
      const result = view(
        [
          shell("offset-same", {
            ignoredAt: at,
            latestReport: report("2026-06-20T02:00:00.000+02:00"),
          }),
          shell("no-report", { ignoredAt: at, latestReport: null }),
          failedAt("failed-before", "2026-06-19T23:00:00.000Z"),
          shell("pinned", { ignoredAt: at, latestReport: report(at), pinnedAt: at }),
        ],
        { "failed-before": "failed" },
      );
      expect(ids(result.later)).toEqual(["failed-before", "no-report", "offset-same", "pinned"]);
    });

    it("ignores a thread whose run failed after its last report until the next change", () => {
      const t1 = "2026-06-20T01:00:00.000Z";
      const t2 = "2026-06-20T02:00:00.000Z";
      const ignoredAfterFailure = (id: string, overrides: Partial<EnvironmentThreadShell> = {}) => {
        const failed = failedAt(id, t1);
        const seen = ignoreSeenReportAt(failed);
        expect(seen).toBe(t1);
        return { ...failed, ignoredAt: seen, ...overrides };
      };
      const failedAgain = ignoredAfterFailure("failed-again", { latestRun: run(t2, "failed") });
      const result = view(
        [
          ignoredAfterFailure("quiet"),
          { ...failedAgain, runtime: { ...failedAgain.runtime!, updatedAt: t2 } },
          ignoredAfterFailure("replied", { latestReport: report(t2) }),
        ],
        { quiet: "failed", "failed-again": "failed", replied: "failed" },
      );
      expect(ids(result.later)).toEqual(["quiet"]);
      expect(ids(result.needsYou)).toEqual(expect.arrayContaining(["failed-again", "replied"]));
    });

    it("does not count commentary from the running run as a reply", () => {
      const running = (startedAt: string) => ({
        ...run(startedAt),
        status: "running" as const,
        completedAt: null,
      });
      const result = view(
        [
          shell("commentary", {
            ignoredAt: at,
            latestReport: report(later),
            latestRun: running(at),
          }),
          shell("unknown-start", {
            ignoredAt: at,
            latestReport: report(later),
            latestRun: { ...running(at), startedAt: null, requestedAt: null },
          }),
          shell("woke-after-reply", {
            ignoredAt: at,
            latestReport: report(later),
            latestRun: running("2026-06-20T02:00:00.000Z"),
          }),
        ],
        { commentary: "working", "unknown-start": "working", "woke-after-reply": "working" },
      );
      expect(ids(result.later)).toEqual(["commentary", "unknown-start"]);
      expect(ids(result.inProgress)).toEqual(["woke-after-reply"]);
    });

    it("brings back a run ignored while working once it ends on the message the card did not show", () => {
      const working = shell("final-reply", {
        latestReport: report(later),
        latestRun: { ...run(at), status: "running", completedAt: null },
      });
      const seen = ignoreSeenReportAt(working);
      expect(seen).toBe(at);
      const result = view(
        [
          { ...working, ignoredAt: seen },
          { ...working, id: ThreadId.make("finished"), ignoredAt: seen, latestRun: run(later) },
        ],
        { "final-reply": "working", finished: "completed" },
      );
      expect(ids(result.later)).toEqual(["final-reply"]);
      expect(ids(result.needsYou)).toEqual(["finished"]);
    });

    it("hides a queued thread and keeps a start failure visible", () => {
      const result = view([
        shell("queued", { ignoredAt: at, latestRun: null, inbox: inbox({ held: true }) }),
        shell("start-failed", {
          ignoredAt: at,
          latestRun: null,
          inbox: inbox({ held: true, holdError: "no provider" }),
        }),
      ]);
      expect(ids(result.later)).toEqual(["queued"]);
      expect(ids(result.needsYou)).toEqual(["start-failed"]);
    });

    it("orders rows with no wake time before timed rows, by key", () => {
      const result = view([
        shell("snoozed", { snoozedUntil: future }),
        shell("b-ignored", { ignoredAt: at }),
        shell("a-ignored", { ignoredAt: at }),
      ]);
      expect(ids(result.later)).toEqual(["a-ignored", "b-ignored", "snoozed"]);
    });
  });
});

describe("buildInboxView order", () => {
  const projectA = ProjectId.make("project-a");
  const projectB = ProjectId.make("project-b");
  const at = (hour: number) => `2026-06-20T${String(hour).padStart(2, "0")}:00:00.000Z`;
  const done = (
    id: string,
    hour: number,
    priority: OrchestrationV2ThreadInboxSummary["priority"],
    overrides: Partial<EnvironmentThreadShell> = {},
    environmentId: EnvironmentId = envA,
  ) =>
    shell(
      id,
      { latestRun: run(at(hour)), inbox: inbox({ priority }), projectId: projectA, ...overrides },
      environmentId,
    );
  const completed = (rows: ReadonlyArray<EnvironmentThreadShell>) =>
    Object.fromEntries(rows.map((row) => [row.id, "completed" as const]));

  it("lifts urgent rows above a higher-ranked project, then ranks project over priority", () => {
    const threads = [
      done("low-top", 1, "low", { projectId: projectA }),
      done("high-side", 2, "high", { projectId: projectB }),
      done("urgent-side", 3, "urgent", { projectId: projectB }),
    ];
    const result = view(threads, completed(threads), { [envA]: [projectA, projectB] });
    expect(ids(result.needsYou)).toEqual(["urgent-side", "low-top", "high-side"]);
    expect(result.needsYou[0]!.urgent).toBe(true);
    expect(result.needsYou[1]!.score).toBe(202);
  });

  it("puts the newest activity first on equal scores", () => {
    const threads = [done("old", 1, "medium"), done("new", 5, "medium"), done("mid", 3, null)];
    expect(ids(view(threads, completed(threads)).needsYou)).toEqual(["new", "mid", "old"]);
  });

  it("applies project order inside each environment only", () => {
    const threads = [
      done("a-ranked-low", 1, "low", { projectId: projectA }, envA),
      done("a-side-high", 2, "high", { projectId: projectB }, envA),
      done("b-medium", 3, "medium", { projectId: projectA }, envB),
    ];
    const result = view(threads, completed(threads), { [envA]: [projectA] });
    // env A keeps its own order; env B's medium row competes on priority with env A's head.
    expect(ids(result.needsYou)).toEqual(["b-medium", "a-ranked-low", "a-side-high"]);
  });

  it("orders the queue by urgency, score, then oldest filed, with positions per environment", () => {
    const held = (
      id: string,
      hour: number,
      priority: OrchestrationV2ThreadInboxSummary["priority"],
      environmentId: EnvironmentId = envA,
      startNow = false,
    ) =>
      shell(
        id,
        {
          latestRun: null,
          inbox: inbox({ priority, held: true, filedAt: at(hour), startNow }),
        },
        environmentId,
      );
    const threads = [
      held("medium-new", 4, "medium"),
      held("medium-old", 2, "medium"),
      held("urgent", 6, "urgent"),
      held("low-now", 7, "low", envA, true),
      held("b-high", 1, "high", envB),
      shell("running"),
    ];
    const result = view(threads, { running: "working" });
    expect(result.inProgress.map((row) => [row.thread.id, row.queuePosition])).toEqual([
      ["running", null],
      ["low-now", 1],
      ["urgent", 2],
      ["b-high", 1],
      ["medium-old", 3],
      ["medium-new", 4],
    ]);
  });

  it("sorts later by soonest wake and done by newest settled", () => {
    const result = view([
      shell("wake-late", { snoozedUntil: "2026-06-23T00:00:00.000Z" }),
      shell("wake-soon", { snoozedUntil: "2026-06-21T00:00:00.000Z" }),
      shell("settled-old", { settledOverride: "settled", settledAt: at(1) }),
      shell("settled-new", { settledOverride: "settled", settledAt: at(8) }),
    ]);
    expect(ids(result.later)).toEqual(["wake-soon", "wake-late"]);
    expect(ids(result.done)).toEqual(["settled-new", "settled-old"]);
  });
});

describe("buildInboxView summary", () => {
  const before = "2026-06-20T09:59:00.000Z";
  const report = (line: string, at = before) => ({ headline: null, line, at });
  const withReport = { latestReport: report("Moved snooze into the store.") };
  const summaries = (result: InboxView) =>
    Object.fromEntries(
      [...result.needsYou, ...result.inProgress, ...result.later, ...result.done].map((row) => [
        row.thread.id,
        row.summary,
      ]),
    );
  const failedShell = (id: string, lastError: string | null) => {
    const base = shell(id, { ...withReport, latestRun: run("2026-06-20T10:00:00.000Z", "failed") });
    return {
      ...base,
      runtime: {
        status: "failed" as const,
        activeRunId: null,
        providerInstanceId: base.providerInstanceId,
        providerName: null,
        lastError,
        updatedAt: "2026-06-20T10:00:00.000Z",
      },
    };
  };
  const queued = (id: string, filedAt: string) =>
    shell(id, { latestRun: null, inbox: inbox({ held: true, filedAt }) });

  it("says what each row wants, first matching rule wins", () => {
    const result = view(
      [
        shell("approval", withReport),
        shell("input", withReport),
        shell("plan", withReport),
        shell("guest", withReport),
        shell("start-failed", {
          latestRun: null,
          inbox: inbox({ held: true, filedAt: before, holdError: "no worktree" }),
        }),
        failedShell("failed", "Provider crashed"),
        failedShell("failed-quiet", null),
        shell("limited", withReport),
        queued("queued-1", "2026-06-20T09:00:00.000Z"),
        queued("queued-2", "2026-06-20T09:01:00.000Z"),
        queued("queued-3", "2026-06-20T09:02:00.000Z"),
        shell("completed", withReport),
        shell("finished", withReport),
        shell("later", { ...withReport, snoozedUntil: future, snoozedAt: before }),
        shell("done", { ...withReport, settledOverride: "settled", settledAt: before }),
        shell("silent"),
      ],
      {
        approval: "approval",
        input: "input",
        plan: "plan",
        guest: "guest",
        limited: "limited",
        completed: "completed",
      },
    );
    expect(summaries(result)).toEqual({
      approval: "Wants your approval",
      input: "Asks you a question",
      plan: "Has a plan for you to review",
      guest: "A guest message waits for you",
      "start-failed": "Could not start: no worktree",
      failed: "Failed: Provider crashed",
      "failed-quiet": "Moved snooze into the store.",
      limited: "At its usage limit",
      "queued-1": "Queued · 1st in line",
      "queued-2": "Queued · 2nd in line",
      "queued-3": "Queued · 3rd in line",
      completed: "Moved snooze into the store.",
      finished: "Moved snooze into the store.",
      later: "Moved snooze into the store.",
      done: "Moved snooze into the store.",
      silent: "",
    });
  });

  it("cuts a long start or run error to 112 characters", () => {
    const error = `${"word ".repeat(40)}end`;
    const result = summaries(
      view([
        shell("start-failed", {
          latestRun: null,
          inbox: inbox({ held: true, filedAt: before, holdError: error }),
        }),
        failedShell("failed", error),
      ]),
    );
    for (const summary of [result["start-failed"]!, result.failed!]) {
      expect(summary.length).toBeLessThanOrEqual(112);
      expect(summary.endsWith("…")).toBe(true);
    }
    expect(result["start-failed"]!.startsWith("Could not start: word")).toBe(true);
    expect(result.failed!.startsWith("Failed: word")).toBe(true);
  });

  it("running row keeps the previous report", () => {
    const running = (id: string, reportAt: string) =>
      shell(id, {
        latestRun: {
          ...run("2026-06-20T10:00:00.000Z"),
          status: "running",
          completedAt: null,
        },
        latestReport: report(`Report of ${id}.`, reportAt),
      });
    const result = view(
      [running("previous", before), running("current", "2026-06-20T10:01:00.000Z")],
      { previous: "working", current: "working" },
    );
    expect(summaries(result)).toEqual({ previous: "Report of previous.", current: "" });
  });

  it("hiddenKeys drops the row from needs-you and leaves the other tabs alone", () => {
    const threads = [
      shell("answered"),
      shell("next"),
      shell("running", { latestRun: { ...run(before), status: "running", completedAt: null } }),
      shell("later", { snoozedUntil: future, snoozedAt: before }),
    ];
    const result = buildInboxView({
      threads,
      statusOf: (thread) => (thread.id === "running" ? "working" : null),
      projectOrderByEnvironment: new Map(),
      now: NOW,
      hiddenKeys: new Set(
        threads
          .map((thread) => `${thread.environmentId}:${thread.id}`)
          .filter((key) => !key.endsWith(":next")),
      ),
    });
    expect(ids(result.needsYou)).toEqual(["next"]);
    expect(ids(result.inProgress)).toEqual(["running"]);
    expect(ids(result.later)).toEqual(["later"]);
  });
});

describe("presentThreadShell", () => {
  it("keeps the inbox summary", () => {
    const summary = inbox({ priority: "high", held: true });
    expect(presentThreadShell(envA, { ...v2ThreadShell, inbox: summary }).inbox).toEqual(summary);
    expect(presentThreadShell(envA, v2ThreadShell).inbox).toBeNull();
  });

  it("keeps the report with an ISO time", () => {
    const latestReport = {
      headline: "Done",
      line: "Done",
      at: DateTime.makeUnsafe("2026-06-20T09:00:00.000Z"),
    };
    expect(presentThreadShell(envA, { ...v2ThreadShell, latestReport }).latestReport).toEqual({
      headline: "Done",
      line: "Done",
      at: "2026-06-20T09:00:00.000Z",
    });
    expect(presentThreadShell(envA, v2ThreadShell).latestReport).toBeNull();
  });
});

describe("parseAgentReport", () => {
  it("reads a bold headline, the body and recommended options", () => {
    const report = parseAgentReport(
      [
        "",
        "**Ship the parser fix?**",
        "",
        "I fixed the parser. The tests pass.",
        "",
        "## Options",
        "1. Ship it (Recommended)",
        "2) Change the error text first",
      ].join("\n"),
    );
    expect(report).toEqual({
      status: null,
      headline: "Ship the parser fix?",
      headlineReliability: null,
      fields: [],
      body: "I fixed the parser. The tests pass.",
      details: null,
      decided: [],
      options: [
        { number: 1, text: "Ship it", cost: null, recommended: true },
        { number: 2, text: "Change the error text first", cost: null, recommended: false },
      ],
      ask: null,
    });
  });

  it("keeps trailing punctuation after the bold headline", () => {
    expect(parseAgentReport("**Done: the tests pass**.\n\nNothing needs you.").headline).toBe(
      "The tests pass.",
    );
  });

  it("has no headline when line one is not wholly bold", () => {
    const report = parseAgentReport(
      "I looked at **two** files.\n\nMore text.\n\n### options\n1. Keep going",
    );
    expect(report.headline).toBeNull();
    expect(report.body).toBe("I looked at **two** files.\n\nMore text.");
    expect(report.options).toEqual([
      { number: 1, text: "Keep going", cost: null, recommended: false },
    ]);
  });

  it("uses the last Options heading and ends the section at the next heading", () => {
    const report = parseAgentReport(
      [
        "**Pick one**",
        "## Options",
        "1. Old idea",
        "Body text.",
        "## Options",
        "1. First",
        "2. Second (recommended)",
        "## Notes",
        "Tail note.",
      ].join("\n"),
    );
    expect(report.options.map((option) => option.text)).toEqual(["First", "Second"]);
    expect(report.options[1]!.recommended).toBe(true);
    expect(report.body).toBe("## Options\n1. Old idea\nBody text.\n## Notes\nTail note.");
  });

  it("keeps at most 9 options", () => {
    const lines = Array.from({ length: 11 }, (_, index) => `${index + 1}. Option ${index + 1}`);
    const report = parseAgentReport(["## Options", ...lines].join("\n"));
    expect(report.options).toHaveLength(9);
    expect(report.options.at(-1)).toEqual({
      number: 9,
      text: "Option 9",
      cost: null,
      recommended: false,
    });
    expect(report.body).toBe("");
  });

  it("formats an option pick as a reply", () => {
    expect(inboxOptionReply({ number: 2, text: "Ship it" })).toBe("Option 2: Ship it");
  });
});

describe("splitInboxTaskList", () => {
  it("returns the items of a list with 2 or more items", () => {
    expect(splitInboxTaskList("- Fix login\n\n* Add tests\n• Update docs\n1. One\n2) Two")).toEqual(
      ["Fix login", "Add tests", "Update docs", "One", "Two"],
    );
  });

  it("returns null for a single item or any line that is not a list item", () => {
    expect(splitInboxTaskList("- Only one")).toBeNull();
    expect(splitInboxTaskList("Do these:\n- One\n- Two")).toBeNull();
    expect(splitInboxTaskList("")).toBeNull();
  });
});

describe("inboxTaskTitle", () => {
  it("uses the first line without its list mark and emphasis", () => {
    expect(inboxTaskTitle("\n- **Fix** the `login` _flow_ in snake_case_name\nmore")).toBe(
      "Fix the login flow in snake_case_name",
    );
  });

  it("cuts long titles at a word boundary to 80 characters", () => {
    const title = inboxTaskTitle(`${"word ".repeat(30)}end`);
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith("word…")).toBe(true);
  });
});

describe("runFilesChanged", () => {
  const file = { path: "a.ts", kind: "modified", additions: 1, deletions: 0 } as const;
  const ready = "ready" as const;

  it.each([
    ["counts the listed files", [{ runId: "run-1", status: ready, files: [file] }], "run-1", 1],
    [
      "counts the totals when the file list is cut",
      [{ runId: "run-1", status: ready, files: [], filesTotal: { count: 3 } }],
      "run-1",
      3,
    ],
    [
      "is 0 when the run changed nothing, such as a run that only merged elsewhere",
      [
        { runId: "run-1", status: ready, files: [file] },
        { runId: "run-2", status: ready, files: [] },
      ],
      "run-2",
      0,
    ],
    [
      "reads the run's last ready checkpoint",
      [
        { runId: "run-1", status: ready, files: [file] },
        { runId: "run-1", status: "missing" as const, files: [] },
      ],
      "run-1",
      1,
    ],
    [
      "is unknown when no checkpoint could be captured, such as a folder without git",
      [{ runId: "run-1", status: "missing" as const, files: [] }],
      "run-1",
      null,
    ],
    ["is unknown with no run", [{ runId: "run-1", status: ready, files: [file] }], null, null],
  ])("%s", (_name, checkpoints, runId, expected) => {
    expect(runFilesChanged(checkpoints, runId)).toBe(expected);
  });
});
