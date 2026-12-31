import { RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createModelSelection } from "@t3tools/shared/model";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import {
  CLAUDE_PROVIDER,
  dispatchedCommands,
  type FakeDriver,
  type FakeThread,
  installFakeEnvironment,
  putThread,
  rejectPendingCommand,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { toastManager } from "../ui/toast";
import { CoordinatorBubble } from "./CoordinatorBubble";
import { CoordinatorDock } from "./CoordinatorDock";
import { useCoordinatorUi } from "./coordinatorUi";
import { pictureFile, serveUploads, uploadedPicture } from "./pictures.testkit";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the socket is the only fake layer, as in the app tests
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const at = (time: string) => DateTime.makeUnsafe(`2026-03-17T${time}:00.000Z`);
const coordinator = threadWithHistory("coordinator-1", 1);
const withShell = (shell: FakeThread["shell"]): FakeThread => ({ ...coordinator, shell: shell! });
const box = () => page.getByRole("textbox", { name: "Tell the coordinator what you need" });
const chat = () => page.getByRole("region", { name: "Chat with the coordinator" });
const commandsOf = (type: string) =>
  dispatchedCommands().filter((command) => command.type === type);

function setup(
  thread: FakeThread | null,
  options: Parameters<typeof installFakeEnvironment>[1] = { acceptCommands: true },
) {
  localStorage.clear();
  useCoordinatorUi.setState({
    open: null,
    about: false,
    drafts: {},
    notes: {},
    chat: false,
    chatText: "",
    chatImages: [],
    chatSends: null,
    model: null,
  });
  return installFakeEnvironment(thread === null ? [] : [thread], {
    ...options,
    capabilities: { coordinatorMap: true },
  });
}

function Page() {
  const open = useCoordinatorUi((state) => state.open);
  return (
    <AppAtomRegistryProvider>
      <div className="relative h-150">
        {open === null ? null : (
          <CoordinatorBubble key={open} open={open} sessions={[]} onSize={() => undefined} />
        )}
        <CoordinatorDock sessions={[]} isAway={open !== null}>
          <button type="button">Answer 2 questions</button>
        </CoordinatorDock>
      </div>
    </AppAtomRegistryProvider>
  );
}

describe("the box for the coordinator", () => {
  it("opens the chat, sends the words, and says that the coordinator works on them", async () => {
    using _environment = setup(coordinator);
    await using _screen = await render(<Page />);
    await expect.element(page.getByText("Answer 2 questions")).toBeVisible();
    await userEvent.click(box());
    await expect.element(chat()).toBeVisible();
    await expect.element(page.getByText("Answer 2 questions")).not.toBeInTheDocument();
    await userEvent.keyboard("Fix the login page{Enter}");
    await expect.element(box()).toHaveValue("");
    await expect.element(chat().getByText("Fix the login page")).toBeVisible();
    await vi.waitFor(() =>
      expect(commandsOf("message.dispatch")).toMatchObject([
        { threadId: "coordinator-1", text: expect.stringMatching(/^Fix the login page\n/) },
      ]),
    );
    await act(() =>
      putThread(
        withShell({
          status: "running",
          latestRunId: RunId.make("coordinator-run-2"),
          activeRunId: RunId.make("coordinator-run-2"),
          latestRunCompletedAt: null,
        }),
      ),
    );
    await expect.element(chat().getByText("Works on it")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(chat()).not.toBeInTheDocument();
    await expect.element(page.getByText("Answer 2 questions")).toBeVisible();
  });

  it("gives the words back when they did not arrive", async () => {
    using _environment = setup(coordinator, {});
    using toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    await using _screen = await render(<Page />);
    await userEvent.click(box());
    await userEvent.keyboard("Fix the login page{Enter}And be quick");
    await vi.waitFor(() => expect(commandsOf("message.dispatch")).toHaveLength(1));
    await rejectPendingCommand("The session is gone");
    await expect.element(box()).toHaveValue("Fix the login page\n\nAnd be quick");
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  it("takes a pasted picture, which can go again", async () => {
    using _environment = setup(coordinator);
    await using _screen = await render(<Page />);
    await userEvent.click(box());
    const clipboardData = new DataTransfer();
    clipboardData.items.add(pictureFile("shot.png"));
    await act(() =>
      box()
        .element()
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
        ),
    );
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    // The words wait for the upload, so the picture is never lost.
    await expect.element(page.getByRole("button", { name: "Send" })).toBeDisabled();
    await userEvent.click(page.getByRole("button", { name: "Remove shot.png" }));
    await expect.element(page.getByRole("img", { name: "shot.png" })).not.toBeInTheDocument();
  });

  it("sends a picture without words, and gives it back when it did not arrive", async () => {
    using _environment = setup(coordinator, {});
    using _uploads = serveUploads();
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    useCoordinatorUi.setState({ chatImages: [uploadedPicture("shot")] });
    await using _screen = await render(<Page />);
    await userEvent.click(box());
    await userEvent.keyboard("{Enter}");
    await expect.element(chat().getByRole("img", { name: "shot.png" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Remove shot.png" }))
      .not.toBeInTheDocument();
    await vi.waitFor(() =>
      expect(commandsOf("message.dispatch")).toMatchObject([
        {
          attachments: [{ id: "upload-shot" }],
          context: { records: [{ kind: "coordinator-brief" }, { attachmentId: "upload-shot" }] },
        },
      ]),
    );
    await rejectPendingCommand("The session is gone");
    await expect.element(page.getByRole("button", { name: "Remove shot.png" })).toBeVisible();
  });

  it("shows a new answer above the box until the chat is open", async () => {
    using _environment = setup(
      withShell({
        latestRunCompletedAt: at("20:00"),
        lastVisitedAt: at("19:00"),
        latestReport: { headline: null, line: "Which project do you mean?", at: at("20:00") },
      }),
    );
    await using _screen = await render(<Page />);
    await userEvent.click(page.getByRole("button", { name: /Which project do you mean\?/ }));
    await expect.element(chat()).toBeVisible();
    await expect.element(box()).toHaveFocus();
    await vi.waitFor(() =>
      expect(commandsOf("thread.visit")).toMatchObject([
        { threadId: "coordinator-1", visitedAt: "2026-03-17T20:00:00.000Z" },
      ]),
    );
  });

  it("closes for a question", async () => {
    using _environment = setup(coordinator);
    await using _screen = await render(<Page />);
    await userEvent.click(box());
    await expect.element(chat()).toBeVisible();
    await act(() => useCoordinatorUi.setState({ open: "@coord" }));
    await act(() => useCoordinatorUi.setState({ open: null }));
    await expect.element(page.getByText("Answer 2 questions")).toBeVisible();
    await expect.element(chat()).not.toBeInTheDocument();
  });

  it("stands in the coordinator's own card too, which gives way to the chat", async () => {
    using _environment = setup(coordinator);
    await using _screen = await render(<Page />);
    await expect.element(box()).toBeVisible();
    await act(() => useCoordinatorUi.setState({ open: "@coord" }));
    const card = page.getByRole("region", { name: "Coordinator", exact: true });
    await userEvent.click(card.getByRole("textbox"));
    await userEvent.keyboard("Fix the login page{Enter}");
    await expect.element(card).not.toBeInTheDocument();
    await expect.element(chat().getByText("Fix the login page")).toBeVisible();
    await expect.element(box()).toHaveFocus();
    await vi.waitFor(() => expect(commandsOf("message.dispatch")).toHaveLength(1));
  });
});

describe("the coordinator's card", () => {
  const providers = [
    {
      ...CLAUDE_PROVIDER,
      models: [
        { ...CLAUDE_PROVIDER.models[0]!, slug: "claude-opus-5-6", name: "Claude Opus 5.6" },
        { ...CLAUDE_PROVIDER.models[0]!, slug: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
      ],
    },
  ];
  const pickHaiku = async () => {
    await act(() => useCoordinatorUi.setState({ open: "@coord" }));
    await userEvent.click(page.getByRole("button", { name: /^Model of the coordinator/ }));
    await userEvent.click(page.getByRole("option", { name: /Haiku/ }));
  };
  const CLAUDE = ProviderInstanceId.make("claudeAgent");
  const haiku = { instanceId: CLAUDE, model: "claude-haiku-5-5" };

  it("changes the model of the coordinator", async () => {
    using _environment = setup(
      { ...coordinator, modelSelection: createModelSelection(CLAUDE, "claude-opus-5-6") },
      { acceptCommands: true, providers },
    );
    await using _screen = await render(<Page />);
    await expect.element(box()).toBeVisible();
    await pickHaiku();
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toMatchObject([
        { threadId: "coordinator-1", modelSelection: haiku },
      ]),
    );
  });

  it("starts with the strongest model, or with the one that the user chose before", async () => {
    using _environment = setup(null, { acceptCommands: true, providers });
    await using _screen = await render(<Page />);
    await expect.element(box()).toBeVisible();
    await act(() => useCoordinatorUi.setState({ open: "@coord" }));
    await expect.element(page.getByRole("button", { name: /Claude Opus 5\.6/ })).toBeVisible();
    await act(() => useCoordinatorUi.setState({ open: null }));
    await pickHaiku();
    await expect.element(page.getByRole("button", { name: /Claude Haiku 5\.5/ })).toBeVisible();
    expect(useCoordinatorUi.getState().model).toMatchObject(haiku);
  });
});
