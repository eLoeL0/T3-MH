import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { coordinatorBriefMessage } from "@t3tools/shared/coordinator";
import { describe, expect, it } from "vite-plus/test";

import { chatLines } from "./chatLines";

const item = (id: string, value: object) => ({ id, ...value }) as OrchestrationV2TurnItem;
const picture = { type: "image", id: "picture" };
const said = (id: string, text: string, title?: string, attachments: object[] = []) =>
  item(`item-${id}`, {
    type: "user_message",
    messageId: id,
    createdBy: "user",
    attachments,
    ...coordinatorBriefMessage({
      text,
      sessions: [],
      ...(title === undefined
        ? {}
        : { about: { threadId: ThreadId.make("a"), title, question: "Rent it?" } }),
    }),
  });
const answered = (id: string, text: string) => item(id, { type: "assistant_message", text });

describe("the chat with the coordinator", () => {
  it("shows the user's own words and only the last thing that the coordinator said to them", () => {
    expect(
      chatLines([
        said("1", "Rent it", "Shop server"),
        answered("2", "I look at the session."),
        item("3", { type: "command_execution" }),
        answered("4", "I told Shop server to rent it."),
        said("5", "Fix the PDF button", undefined, [picture, { type: "file", id: "notes" }]),
      ]),
    ).toEqual([
      { id: "1", mine: true, text: "Rent it", to: "Shop server", pictures: [] },
      { id: "4", mine: false, text: "I told Shop server to rent it.", to: null, pictures: [] },
      { id: "5", mine: true, text: "Fix the PDF button", to: null, pictures: [picture] },
    ]);
  });

  it("leaves out messages from agents, empty answers and what is long ago", () => {
    const items = [
      item("w", { type: "user_message", createdBy: "agent", text: "Your task ended" }),
      answered("x", " "),
      ...Array.from({ length: 12 }, (_, index) => said(`${index}`, `Wish ${index}`)),
    ];
    const lines = chatLines(items);
    expect(lines).toHaveLength(10);
    expect(lines.at(-1)?.text).toBe("Wish 11");
  });
});
