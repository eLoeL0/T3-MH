import { describe, expect, it } from "vite-plus/test";

import { legacyRowsToHtml, type NotesState, removeTab, restoreTab } from "./sidebarNotes";

const state = (activeTabId: string): NotesState => ({
  tabs: ["a", "b", "c"].map((id) => ({ id, title: id, html: "" })),
  activeTabId,
});

describe("sidebar notes", () => {
  it("moves first-release lines into one page, grouping checklist runs", () => {
    expect(
      legacyRowsToHtml([
        { text: "Shop <today>", todo: false, done: false },
        { text: "Milk & eggs", todo: true, done: true },
        { text: "Bread", todo: true, done: false },
        { text: "Later", todo: false, done: false },
        { text: "Call", todo: true, done: false },
      ]),
    ).toBe(
      "<p>Shop &lt;today&gt;</p>" +
        '<ul data-type="taskList">' +
        '<li data-type="taskItem" data-checked="true"><p>Milk &amp; eggs</p></li>' +
        '<li data-type="taskItem" data-checked="false"><p>Bread</p></li>' +
        "</ul><p>Later</p>" +
        '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Call</p></li></ul>',
    );
  });

  it("opens a neighbour when the open tab is removed, and keeps the last tab", () => {
    expect(removeTab(state("b"), "b").activeTabId).toBe("c");
    expect(removeTab(state("c"), "c").activeTabId).toBe("b");
    expect(removeTab(state("a"), "c").activeTabId).toBe("a");
    const single: NotesState = { tabs: [{ id: "a", title: "a", html: "x" }], activeTabId: "a" };
    expect(removeTab(single, "a")).toBe(single);
  });

  it("puts an undone tab back in its place, once", () => {
    const removed = removeTab(state("b"), "b");
    const restored = restoreTab(removed, { id: "b", title: "b", html: "" }, 1);
    expect(restored.tabs.map((tab) => tab.id)).toEqual(["a", "b", "c"]);
    expect(restored.activeTabId).toBe("b");
    expect(restoreTab(restored, { id: "b", title: "b", html: "" }, 1)).toBe(restored);
  });
});
