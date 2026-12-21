import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useSessionGridStore } from "../../sessionGridStore";
import { clearSidebarOrder } from "../../sidebarOrderStore";
import { SidebarGridPresetBar } from "./SidebarGridPresetBar";

function setup(name: string | null) {
  useSessionGridStore.setState({
    presets: [{ id: "preset", name, rows: 2, cols: 2, source: { kind: "custom", members: [] } }],
    activePresetId: null,
    lastCustomPresetId: null,
    open: false,
  });
  clearSidebarOrder();
  return <SidebarGridPresetBar projectGroups={[]} gridActive={false} />;
}

const presetName = () => useSessionGridStore.getState().presets[0]!.name;
const nameInput = () => page.getByRole("textbox", { name: "Grid preset name" });

describe("SidebarGridPresetBar rename", () => {
  it("commits a new name on Enter after a double click", async () => {
    await using _screen = await render(setup(null));
    await userEvent.dblClick(page.getByRole("button", { name: "Grid", exact: true }));
    await userEvent.fill(nameInput(), "  Work  ");
    await userEvent.keyboard("{Enter}");
    expect(presetName()).toBe("Work");
    await expect.element(page.getByRole("button", { name: "Work", exact: true })).toBeVisible();
  });

  it("keeps the old name on Escape", async () => {
    await using _screen = await render(setup("Work"));
    await userEvent.dblClick(page.getByRole("button", { name: "Work", exact: true }));
    await userEvent.fill(nameInput(), "Other");
    await userEvent.keyboard("{Escape}");
    expect(presetName()).toBe("Work");
    await expect.element(page.getByRole("button", { name: "Work", exact: true })).toBeVisible();
  });

  it("restores the derived name when the new name is empty", async () => {
    await using _screen = await render(setup("Work"));
    await userEvent.dblClick(page.getByRole("button", { name: "Work", exact: true }));
    await userEvent.fill(nameInput(), "");
    await userEvent.keyboard("{Enter}");
    expect(presetName()).toBeNull();
    await expect.element(page.getByRole("button", { name: "Grid", exact: true })).toBeVisible();
  });
});
