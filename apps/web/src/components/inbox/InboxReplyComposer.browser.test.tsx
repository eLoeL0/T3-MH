import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderSkill } from "@t3tools/contracts/server";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { installInboxCommands } from "../../shortcuts/inboxCommands";
import { makeThreadFixture } from "../../test-fixtures";
import { InboxReplyComposer } from "./InboxReplyComposer";

const babysit: ServerProviderSkill = {
  name: "babysit",
  path: "/skills/babysit/SKILL.md",
  description: "Watch a pull request until it merges",
  enabled: true,
};

const mocks = vi.hoisted(() => ({ providers: [] as ReadonlyArray<ServerProvider> }));

/** Resets the shared mock state at the top of each test. */
function setup(skills: ReadonlyArray<ServerProviderSkill> = []) {
  mocks.providers = [
    {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [...skills],
    },
  ];
}

// The thread fixture lives on `environment-test`; its provider list is the one the reply reads.
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentProviders: (() => new Map([["environment-test", mocks.providers]])) as never,
}));

const thread = makeThreadFixture();

function composer(handlers: { onSend?: () => void; onCancel?: () => void } = {}) {
  return (
    <InboxReplyComposer
      thread={thread}
      onSend={handlers.onSend ?? vi.fn()}
      onCancel={handlers.onCancel ?? vi.fn()}
    />
  );
}

const editor = () => page.getByRole("textbox", { name: "Reply" });

async function pngFile(): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = 4;
  canvas.height = 4;
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (value) => (value ? resolve(value) : reject(new Error("Canvas gave no PNG"))),
      "image/png",
    ),
  );
  return new File([blob], "shot.png", { type: "image/png" });
}

function pasteFile(file: File) {
  const data = new DataTransfer();
  data.items.add(file);
  editor()
    .element()
    .dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
}

function dropFile(file: File) {
  const data = new DataTransfer();
  data.items.add(file);
  editor()
    .element()
    .dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
}

describe("InboxReplyComposer", () => {
  it("sends on Enter and starts a new line on Shift+Enter", async () => {
    setup();
    const onSend = vi.fn();
    await using _screen = await render(composer({ onSend }));
    await expect.element(editor()).toHaveFocus();

    await userEvent.keyboard("first{Shift>}{Enter}{/Shift}second");
    await expect.element(editor()).toHaveTextContent("firstsecond");
    expect(onSend).not.toHaveBeenCalled();

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend).toHaveBeenCalledWith({ text: "first\nsecond", context: null, attachments: [] });
  });

  it("picks a skill from the / menu, shows its chip, and sends it as the composer does", async () => {
    setup([babysit]);
    const onSend = vi.fn();
    await using _screen = await render(composer({ onSend }));
    await expect.element(editor()).toHaveFocus();

    await userEvent.keyboard("/bab");
    const option = page.getByRole("option", { name: /babysit/i });
    await expect.element(option).toBeVisible();
    await userEvent.keyboard("{Enter}");

    await expect.element(page.getByRole("option", { name: /babysit/i })).not.toBeInTheDocument();
    await expect.element(editor().getByText("babysit")).toBeVisible();
    expect(onSend).not.toHaveBeenCalled();

    await userEvent.keyboard("the PR{Enter}");
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend).toHaveBeenCalledWith({
      text: "$babysit the PR",
      context: null,
      attachments: [],
    });
  });

  it("pastes an image as a thumbnail, removes it with ✕, and sends a dropped image", async () => {
    setup();
    const onSend = vi.fn();
    await using _screen = await render(composer({ onSend }));
    await expect.element(editor()).toHaveFocus();
    const image = await pngFile();

    pasteFile(image);
    const remove = page.getByRole("button", { name: "Remove shot.png" });
    await expect.element(remove).toBeVisible();
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    await remove.click();
    await expect.element(remove).not.toBeInTheDocument();

    dropFile(image);
    await expect.element(remove).toBeVisible();
    await editor().click();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const [message] = onSend.mock.calls[0]!;
    expect(message.text).toBe(ATTACHMENT_ONLY_BOOTSTRAP_PROMPT);
    expect(message.attachments).toHaveLength(1);
    expect(message.attachments[0]).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(message.attachments[0].dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(message.context?.records).toEqual([
      expect.objectContaining({ kind: "image", attachmentId: message.attachments[0].id }),
    ]);
  });

  it("Escape closes an open menu first, then cancels the reply", async () => {
    setup([babysit]);
    const onCancel = vi.fn();
    await using _screen = await render(composer({ onCancel }));
    await expect.element(editor()).toHaveFocus();

    await userEvent.keyboard("$bab");
    await expect.element(page.getByRole("option", { name: /babysit/i })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("option", { name: /babysit/i })).not.toBeInTheDocument();
    expect(onCancel).not.toHaveBeenCalled();

    await userEvent.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("keeps Inbox keys out of the editor", async () => {
    setup();
    const done = vi.fn();
    const pick = vi.fn();
    using _commands = {
      [Symbol.dispose]: installInboxCommands(() => ({ "inbox.done": done, "inbox.pick1": pick })),
    };
    await using _screen = await render(composer());
    await expect.element(editor()).toHaveFocus();

    (document.activeElement as HTMLElement).blur();
    await userEvent.keyboard("e");
    expect(done).toHaveBeenCalledTimes(1);

    await editor().click();
    await userEvent.keyboard("e1");
    await expect.element(editor()).toHaveTextContent("e1");
    expect(done).toHaveBeenCalledTimes(1);
    expect(pick).not.toHaveBeenCalled();
  });
});
