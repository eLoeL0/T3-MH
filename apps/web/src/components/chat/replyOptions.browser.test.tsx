import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import ChatMarkdown from "../ChatMarkdown";
import { markReplyOptions, pickedReplyOption } from "./replyOptions";

const REPLY = `Two ways to go:

1. Not an option

## Options

<panel color="info">

We copy a **dead website**.

**Email to check when it's back?**

1. Yes, I write \`mail.md\` and [send it](https://example.com) (recommended)
2. No email

</panel>`;

async function setup(text: string) {
  const picked: Array<string | null> = [];
  const screen = await render(
    <div onClick={(event) => picked.push(pickedReplyOption(event.target))}>
      <ChatMarkdown text={text} cwd={undefined} replyStyle />
    </div>,
  );
  const reply = document.querySelector<HTMLElement>(".chat-markdown")!;
  const unmark = markReplyOptions(reply);
  const rows = [...reply.querySelectorAll<HTMLLIElement>("li[data-reply-option]")];
  return { screen, picked, reply, rows, unmark };
}
const underline = (row: Element) => getComputedStyle(row).textDecorationColor;

describe("reply options", () => {
  it("sends the question with the picked option", async () => {
    const { screen, picked, rows, unmark } = await setup(REPLY);
    await using _screen = screen;
    expect(rows.map((row) => row.innerText)).toHaveLength(2);
    await userEvent.click(rows[1]!);
    // Left of the row's text, where its number stands.
    await userEvent.click(rows[0]!, { position: { x: -10, y: 8 }, force: true });
    expect(picked).toEqual([
      "Email to check when it's back? Option 2: No email",
      "Email to check when it's back? Option 1: Yes, I write mail.md and send it",
    ]);
    unmark();
    await userEvent.click(rows[1]!);
    expect(picked.at(-1)).toBeNull();
  });

  it("leaves links and selected text alone", async () => {
    const { screen, picked, rows } = await setup(REPLY);
    await using _screen = screen;
    const link = rows[0]!.querySelector("a")!;
    link.addEventListener("click", (event) => event.preventDefault());
    link.click();
    getSelection()!.selectAllChildren(rows[1]!);
    rows[1]!.click();
    expect(picked).toEqual([null, null]);
  });

  it.each([
    ["no question", "## Options\n\n3. A\n4. B", "Option 4: B"],
    ["text after the question", "## Options\n\nGo?\n\nNote.\n\n3. A\n4. B", "Option 4: B"],
    ["no Options heading", "Go?\n\n1. A\n2. B", undefined],
    ["a later section", "## Options\n\nNone.\n\n## Steps\n\n1. A\n2. B", undefined],
  ])("reads a reply with %s", async (_name, text, expected) => {
    const { screen, rows } = await setup(text);
    await using _screen = screen;
    expect(rows[1] && pickedReplyOption(rows[1])).toBe(expected);
  });

  it("underlines the rows on hover, the row under the pointer in full", async () => {
    const { screen, reply, rows } = await setup(REPLY);
    await using _screen = screen;
    // The text itself stands at 90 %, so its half is 45 %.
    const color = getComputedStyle(rows[1]!).color;
    await userEvent.hover(reply.querySelector("p")!);
    await vi.waitFor(() => expect(underline(rows[1]!)).toMatch(/ 0\.45\)$/));
    await userEvent.hover(rows[1]!);
    await vi.waitFor(() => expect(underline(rows[1]!)).toBe(color));
    expect(underline(rows[0]!)).toMatch(/ 0\.45\)$/);
  });
});
