import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts";
import { use, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ModelEffortGrid, ModelEffortGridSlotContext } from "./ModelEffortGrid";
import { ProviderModelPicker } from "./ProviderModelPicker";

const instanceId = ProviderInstanceId.make("codex");

function Picker({ keybindings = [] }: { keybindings?: ResolvedKeybindingsConfig }) {
  const [model, setModel] = useState("original");
  return (
    <>
      <output aria-label="Selected model">{model}</output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={deriveProviderInstanceEntries([
          {
            instanceId,
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-01-01T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
          },
        ])}
        keybindings={keybindings}
        modelOptionsByInstance={
          new Map([
            [
              instanceId,
              [
                { slug: "original", name: "Original model" },
                { slug: "target", name: "Target model" },
              ],
            ],
          ])
        }
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(_, selected) => setModel(selected)}
      />
    </>
  );
}

it("keeps composition keys out of model selection and dismissal", async () => {
  await using screen = await render(<Picker />);
  await page.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await search.fill("Target");
  await expect.element(page.getByRole("option", { name: /Target model/ })).toBeVisible();

  for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ["Enter", "Escape"]) {
      const event = new KeyboardEvent("keydown", {
        key,
        ...nativeEvent,
        bubbles: true,
        cancelable: true,
      });
      await act(() => search.element().dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
      await expect.element(search).toBeVisible();
      await expect
        .element(screen.getByRole("status", { name: "Selected model" }))
        .toHaveTextContent("original");
    }
  }

  await userEvent.keyboard("{Enter}");
  await expect.element(search).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent("target");
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(search).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});

it("picks a model and its effort together from the grid, and typing returns to the list", async () => {
  localStorage.removeItem("t3code:model-picker-view");
  const effort = (ids: ReadonlyArray<string>) => ({
    optionDescriptors: [
      {
        id: "reasoningEffort",
        label: "Reasoning",
        type: "select" as const,
        options: ids.map((id) => ({ id, label: id.toUpperCase(), isDefault: id === "medium" })),
      },
    ],
  });
  const entries = deriveProviderInstanceEntries([
    {
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        {
          slug: "original",
          name: "Original model",
          isCustom: false,
          capabilities: effort(["low", "medium", "high"]),
        },
        {
          slug: "second",
          name: "Second model",
          isCustom: false,
          capabilities: effort(["low", "medium"]),
        },
      ],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));
  const onPick = vi.fn();

  function Grid() {
    const slot = use(ModelEffortGridSlotContext);
    return slot ? (
      <ModelEffortGrid {...slot} currentEffort="medium" defaultSelection={null} onPick={onPick} />
    ) : null;
  }

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instanceId}
      model="original"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
      // A new chat may pick several models; with one picked, the grid still shows.
      onToggleModel={() => {}}
      effortColumn={null}
      effortGrid={<Grid />}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  const grid = page.getByRole("grid", { name: "Model and effort" });
  await expect.element(grid).toHaveFocus();
  await expect
    .element(page.getByRole("gridcell", { name: "Original model, MEDIUM" }))
    .toHaveAttribute("aria-selected", "true");

  // Down from High lands on Medium, the nearest level the second model offers.
  await userEvent.keyboard("{ArrowRight}{ArrowDown}{Enter}");
  expect(onPick).toHaveBeenCalledWith(
    {
      instanceId,
      model: "second",
      active: false,
      effort: { descriptorId: "reasoningEffort", value: "medium" },
    },
    { close: true },
  );
  await expect.element(grid).not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("grid", { name: "Model and effort" })).toHaveFocus();
  await userEvent.keyboard("sec");
  await expect.element(page.getByPlaceholder("Search models...")).toHaveValue("sec");
  await expect.element(page.getByRole("option", { name: /Second model/ })).toBeVisible();
  await expect
    .element(page.getByRole("grid", { name: "Model and effort" }))
    .not.toBeInTheDocument();
});
