import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "Edit from here on the newest message stops the agent and puts the message back",
  WEB,
  async ({ t3, app, screen, browser }) => {
    const project = await t3.project("demo");
    // The showcase recording streams for several seconds, long enough to edit during its turn.
    const thread = await t3.thread({
      project,
      title: "Long work",
      messages: ["Show me around"],
      model: "showcase",
    });
    await t3.open(thread);

    const composer = screen.getByRole("textbox");
    const stop = screen.getByRole("button", "Stop generation");
    await composer.tap();
    await composer.pressSequentially("Make the button blue");
    await browser.keyboard.press("Enter");
    await expect(stop).toBeVisible();
    await app.screenshot("agent-working");
    await screen.getByRole("button", "Edit from here").tap();

    await expect(composer).toContainText("Make the button blue", { timeout: 30_000 });
    await expect(stop).toHaveCount(0);
    await app.screenshot("message-back");

    await composer.pressSequentially(" and round");
    await browser.keyboard.press("Enter");
    await expect(stop).toBeVisible();
    await expect(
      browser.locator('[data-user-message-bubble]:has-text("Make the button blue")'),
    ).toHaveCount(1);
    await app.screenshot("edited-message-sent");
  },
);
