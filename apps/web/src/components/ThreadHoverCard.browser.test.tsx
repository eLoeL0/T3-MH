import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../test/render";
import { ThreadHoverCardActions, keepThreadHoverCardOverAction } from "./ThreadHoverCard";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "./ui/tooltip";

describe("ThreadHoverCard", () => {
  it("stays open while the pointer rests on a row action with its own tooltip", async () => {
    await using _screen = await render(
      <TooltipProvider delay={0} closeDelay={0} timeout={400}>
        <Tooltip onOpenChange={keepThreadHoverCardOverAction}>
          <TooltipTrigger
            delay={0}
            render={<div data-testid="row" style={{ width: 300, padding: 40 }} />}
          >
            <ThreadHoverCardActions>
              <Tooltip>
                <TooltipTrigger delay={0} render={<button type="button" />}>
                  Settle
                </TooltipTrigger>
                <TooltipPopup>Settle thread</TooltipPopup>
              </Tooltip>
            </ThreadHoverCardActions>
          </TooltipTrigger>
          <TooltipPopup side="right">Thread details</TooltipPopup>
        </Tooltip>
      </TooltipProvider>,
      { router: false }, // No route state: the test only drives tooltips.
    );

    await userEvent.hover(page.getByTestId("row"), { position: { x: 5, y: 5 } });
    await expect.element(page.getByText("Thread details")).toBeVisible();

    await userEvent.hover(page.getByRole("button", { name: "Settle" }));
    await expect.element(page.getByText("Settle thread")).toBeVisible();
    await expect.element(page.getByText("Thread details")).toBeVisible();
  });
});
