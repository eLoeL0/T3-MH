import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { AgentChanges, AgentChangesEdit } from "@t3tools/contracts/agentChanges";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import { createChangesOverlay, type LiveChanges } from "./changesOverlay";

const SHOP = ProjectId.make("shop");
const environmentId = EnvironmentId.make("mac");
const listWith = (locked: boolean): AgentChanges => ({
  lockWorks: true,
  changes: [],
  projects: { [SHOP]: { dev: "dev", production: "main", locked } },
});
const open: AgentChangesEdit = { type: "lock", projectId: SHOP, locked: false };

function setup(live: LiveChanges | null = { environmentId, list: listWith(true) }) {
  const registry = AtomRegistry.make();
  const liveAtom = Atom.make(live).pipe(Atom.keepAlive);
  const answers: Array<(result: AtomCommandResult<AgentChanges, Error>) => void> = [];
  const onFailure = vi.fn();
  const { listAtom, edit } = createChangesOverlay<Error>({
    registry,
    liveAtom,
    send: () => new Promise((resolve) => answers.push(resolve)),
    onFailure,
  });
  return {
    edit,
    onFailure,
    answers,
    serverSays: (locked: boolean) =>
      registry.set(liveAtom, { environmentId, list: listWith(locked) }),
    isLocked: () => registry.get(listAtom)?.projects[SHOP]?.locked,
  };
}

describe("the user's own edits over the server's list", () => {
  it("stays from the press until the list of the server has it", async () => {
    const { edit, answers, serverSays, isLocked } = setup();
    edit(open);
    expect(isLocked()).toBe(false);
    // The answer can come before the new list.
    answers[0]!(AsyncResult.success(listWith(false)));
    await Promise.resolve();
    expect(isLocked()).toBe(false);
    serverSays(false);
    expect(isLocked()).toBe(false);
    // Closed again on the phone.
    serverSays(true);
    expect(isLocked()).toBe(true);
  });

  it("goes back when the server does not take it", async () => {
    const { edit, answers, isLocked, onFailure } = setup();
    edit(open);
    answers[0]!(AsyncResult.failure(Cause.fail(new Error("no"))));
    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledOnce());
    expect(isLocked()).toBe(true);
  });

  it("says so when there is no server", () => {
    const { edit, onFailure } = setup(null);
    edit(open);
    expect(onFailure).toHaveBeenCalledWith(null);
  });
});
