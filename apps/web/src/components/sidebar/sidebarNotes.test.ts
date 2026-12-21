import { describe, expect, it } from "vite-plus/test";

import {
  legacyRowsToHtml,
  type NotesState,
  removeTab,
  resizeNotes,
  restoreTab,
} from "./sidebarNotes";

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

  it("resizes the centred window by twice the drag and keeps it within the screen", () => {
    const start = { width: 800, height: 600 };
    const viewport = { width: 1280, height: 800 };
    expect(resizeNotes(start, { x: 1, y: 0 }, { x: 50, y: 99 }, viewport)).toEqual({
      width: 900,
      height: 600,
    });
    expect(resizeNotes(start, { x: -1, y: -1 }, { x: 50, y: 50 }, viewport)).toEqual({
      width: 700,
      height: 500,
    });
    expect(resizeNotes(start, { x: 1, y: 1 }, { x: 999, y: 999 }, viewport)).toEqual({
      width: 1232,
      height: 752,
    });
    expect(resizeNotes(start, { x: 1, y: 1 }, { x: -999, y: -999 }, viewport)).toEqual({
      width: 360,
      height: 240,
    });
  });
});
