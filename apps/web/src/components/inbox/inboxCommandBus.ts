type InboxCommandRunner = (command: string) => boolean;

const runners: InboxCommandRunner[] = [];

/** The Inbox page installs its runner while mounted; the newest one wins. */
export function registerInboxCommandRunner(runner: InboxCommandRunner): () => void {
  runners.push(runner);
  return () => {
    const index = runners.lastIndexOf(runner);
    if (index !== -1) runners.splice(index, 1);
  };
}

/** Runs an `inbox.*` command as if its key was pressed. False when the Inbox page is not mounted. */
export function runInboxCommand(command: string): boolean {
  const runner = runners.at(-1);
  return runner === undefined ? false : runner(command);
}
