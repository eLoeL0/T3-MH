import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import { ThreadId } from "@t3tools/contracts";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import type { InboxCardModel } from "./InboxCard";
import { InboxTriage } from "./InboxTriage";

// The real indicator subscribes to Git and pull request status for the row.
vi.mock(import("../ThreadStatusIndicators"), () => ({
  ThreadRowLeadingStatus: () => <span />,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProject: () => null,
}));

function inboxRow(id: string, title: string): InboxRow {
  const thread = makeThreadFixture({ id: ThreadId.make(id), title });
  return {
    key: `${thread.environmentId}:${id}`,
    thread,
    tab: "needs-you",
    reason: "approval",
    activity: null,
    urgent: false,
    score: 5,
    unread: false,
    filed: false,
    queuePosition: null,
    summary: "Wants your approval",
  };
}

function approvalCard(row: InboxRow, picks: ReadonlyArray<() => void>, done = vi.fn()) {
  const model: InboxCardModel = {
    row,
    kind: "approval",
    projectName: null,
    headline: "Allow the agent to run this command?",
    note: null,
    detail: "rm -rf build",
    body: null,
    cwd: undefined,
    options: ["Allow", "Allow for this session", "Decline"].map((label, index) => ({
      number: index + 1,
      label,
      description: null,
      recommended: false,
      selected: false,
      run: picks[index] ?? vi.fn(),
    })),
    submit: null,
    done: { label: "Done", disabledReason: "Answer the request first.", run: done },
    reply: { disabledReason: "Answer the request first.", run: vi.fn() },
    later: { disabledReason: "Answer the request first.", run: vi.fn() },
    startNow: null,
    setPriority: vi.fn(),
  };
  return model;
}

function Triage(props: {
  readonly rows: ReadonlyArray<InboxRow>;
  readonly cardFor: (row: InboxRow) => InboxCardModel;
}) {
  const [selectedKey, setSelectedKey] = useState(props.rows[0]!.key);
  const selected = props.rows.find((row) => row.key === selectedKey) ?? props.rows[0]!;
  return (
    <>
      <InboxTriage
        rows={props.rows}
        selectedKey={selectedKey}
        card={props.cardFor(selected)}
        showUrgentHeading
        empty={null}
        keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
        onSelect={setSelectedKey}
        onUndo={vi.fn()}
        onNewTask={vi.fn()}
        onOpenThread={vi.fn()}
      />
      <input aria-label="Notes" />
    </>
  );
}

describe("InboxTriage keys", () => {
  it("picks an option by number only while nothing is being typed", async () => {
    const picks = [vi.fn(), vi.fn(), vi.fn()];
    const row = inboxRow("thread-a", "Deploy the docs");
    await using screen = await render(
      <Triage rows={[row]} cardFor={(selected) => approvalCard(selected, picks)} />,
    );

    await userEvent.keyboard("2");
    expect(picks[1]).toHaveBeenCalledOnce();

    await userEvent.click(screen.getByLabelText("Notes"));
    await userEvent.keyboard("1");
    expect(picks[0]).not.toHaveBeenCalled();
  });

  it("keeps Done off on an approval card and says why", async () => {
    const done = vi.fn();
    const row = inboxRow("thread-a", "Deploy the docs");
    await using screen = await render(
      <Triage rows={[row]} cardFor={(selected) => approvalCard(selected, [], done)} />,
    );

    await expect.element(screen.getByRole("button", { name: /^Done/ })).toBeDisabled();
    await expect.element(screen.getByText("Done: Answer the request first.")).toBeVisible();
    await userEvent.keyboard("e");
    expect(done).not.toHaveBeenCalled();
  });

  it("moves the selection with J and K", async () => {
    const rows = [
      inboxRow("thread-a", "First"),
      inboxRow("thread-b", "Second"),
      inboxRow("thread-c", "Third"),
    ];
    await using screen = await render(
      <Triage rows={rows} cardFor={(selected) => approvalCard(selected, [])} />,
    );
    const row = (title: string) => screen.getByRole("button", { name: new RegExp(`^${title}`) });

    await expect.element(row("First")).toHaveAttribute("aria-current", "true");
    await userEvent.keyboard("jj");
    await expect.element(row("Third")).toHaveAttribute("aria-current", "true");
    await userEvent.keyboard("k");
    await expect.element(row("Second")).toHaveAttribute("aria-current", "true");
    await expect.element(screen.getByRole("article", { name: "Card: Second" })).toBeVisible();
  });
});
