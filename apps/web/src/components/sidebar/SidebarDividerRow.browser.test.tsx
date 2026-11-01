import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { SidebarDividerRow } from "./SidebarDividerRow";

function row(label: string) {
  const handlers = { onMove: vi.fn(), onDelete: vi.fn(), onLabelChange: vi.fn() };
  const element = (
    <ul>
      <SidebarDividerRow
        divider={{ id: "line", beforeKey: null, afterKey: null, label }}
        sortableId="sidebar-divider:line"
        sortable={false}
        {...handlers}
      />
    </ul>
  );
  return { element, handlers };
}

const line = () => document.querySelector<HTMLElement>("[data-sidebar-divider]")!;

describe("SidebarDividerRow", () => {
  it("commits trimmed text on Enter after a double click", async () => {
    const { element, handlers } = row("");
    // The row has no router-dependent children.
    await using _screen = await render(element, { router: false });
    await userEvent.dblClick(line());
    await userEvent.keyboard("  Text  {Enter}");
    expect(handlers.onLabelChange).toHaveBeenCalledExactlyOnceWith("line", "Text");
  });

  it("keeps the old text on Escape", async () => {
    const { element, handlers } = row("Old");
    // The row has no router-dependent children.
    await using _screen = await render(element, { router: false });
    await userEvent.dblClick(line());
    await userEvent.keyboard("New{Escape}");
    await expect.element(page.getByText("Old")).toBeVisible();
    expect(handlers.onLabelChange).not.toHaveBeenCalled();
  });

  it("moves only after the pointer passes the drag distance", async () => {
    const { element, handlers } = row("");
    // The row has no router-dependent children.
    await using _screen = await render(element, { router: false });
    const target = line();
    const pointer = (type: string, clientY: number) =>
      target.dispatchEvent(
        new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientY }),
      );
    target.setPointerCapture = () => {};
    pointer("pointerdown", 100);
    pointer("pointermove", 102);
    pointer("pointerup", 102);
    expect(handlers.onMove).not.toHaveBeenCalled();
    pointer("pointerdown", 100);
    pointer("pointermove", 140);
    expect(target.style.transform).toBe("translateY(40px)");
    pointer("pointerup", 140);
    expect(handlers.onMove).toHaveBeenCalledExactlyOnceWith("line", 140);
    expect(target.style.transform).toBe("");
  });

  it("opens the delete menu on right click", async () => {
    const { element, handlers } = row("");
    // The row has no router-dependent children.
    await using _screen = await render(element, { router: false });
    await userEvent.click(line(), { button: "right" });
    expect(handlers.onDelete).toHaveBeenCalledOnce();
  });
});
