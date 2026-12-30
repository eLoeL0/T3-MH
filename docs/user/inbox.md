# Inbox

The Inbox lets you hand many tasks to agents at once and deal with them one
decision at a time. Each task runs as its own thread in its own worktree. A
thread comes back to the Inbox when it finishes, fails, or needs your answer, so
you do not have to watch agents work.

## Open the Inbox

Choose **Inbox** at the top of the sidebar, press `Mod+Alt+Shift+I`, or choose
**Open Inbox** in the command palette. The number beside the sidebar button is
how many threads need you. It turns amber when one of them is urgent.

In the Inbox, the sidebar shows **Needs you**, **In progress**, **Later**, and
**Done** in place of the thread list. Choose **Inbox** again to go back to your
threads.

Each row has two lines: the thread title, then what the agent did or wants from
you. A thread stays in Needs you until you mark it done, the same way an
unsettled thread stays in the sidebar. A thread on the
[Coordinator](./coordinator.md) map asks you there instead. Urgent threads sit above the rest under
their own heading.

## File tasks

Press `N` in the Inbox or choose **New task**. Pick the project, a priority, and
whether the task runs in a new worktree or in the project folder. Paste a list
and each item can become its own task.

Filed tasks wait in a queue on the machine that runs them. At most three run at
once, and the rest start in order as slots free up. Change the limit in
**Settings › Threads › Inbox tasks running at once**. An urgent task, or one you
start with **Start now**, does not wait for a slot. A task that cannot start
shows the reason in Needs you and waits for you to try again.

Filed tasks ask the agent to ask you less. Its answer starts with a status word
(Done, Decide, Blocked, or FYI) and a bold question or result that shows how sure
it is, then a few short points, what it decided on its own, and numbered options
with their costs, so it fits on one card. To reverse something it decided on its
own, reply, for example "undo the timeout change".

## Answer a card

Press `Enter` on a row to open its card in place of the list. The card shows the
status and the agent's question or result as the title, with a pill that shows
how sure the agent is. Below it come a few short points, a folded list of what
the agent decided on its own, and the numbered options with what each one costs. Under the headline, the card shows
how many files the run changed and how long it took, when T3 Code knows them.
The agent's deeper detail is folded under **Details**. A long message scrolls
inside the card.

- `1`–`9` pick an option, approve or decline a request, or answer a question.
- `↑` and `↓` select an option, and `Enter` sends the selected one.
- `R` replies in your own words. `E` marks the thread done. `L` snoozes it.
- `I` ignores the thread until the agent replies.
- `P` sets the priority. `O` opens the full thread. `S` hides the message.
- `Esc` goes back to the list. `J` and `K` move between cards. `Z` undoes the
  last action.

When the agent recommends an option, the card opens with it selected, so
`Enter` sends it. Options that T3 Code adds itself, such as **Merge it**, are
never selected for you. Holding `Enter` down sends the selected option once, not
once per repeat, and an `Enter` just after the card moved on is ignored.

After a pick or a reply, the next card opens at once. The answer waits three
seconds before it sends, so `Z` can take it back and reopen the card. Answers to
approvals and questions send at once, because the agent is waiting on them. `E`
never approves anything: approvals and questions only take a number.

## Ignore a thread

Press `I` or choose **Ignore** to hide a thread from Needs you and In progress
while the agent keeps working. It comes back to Needs you when the agent sends
its next reply, when the run fails, or when the agent asks for approval or
input. A message you send to the thread also ends Ignore.

Ignored threads list under **Later**, marked "Until next reply". Choose **Back
to inbox** there, or press `Z` just after, to bring one back. Ignore is off
while a card waits for your approval or answer.

## Merge it

When an agent finishes a change on its worktree branch, its usual first option
is **Merge it**. Picking it tells the agent to merge its branch into the branch
the worktree was made from, on this machine. The agent never pushes. If that
checkout has uncommitted changes, or the merge conflicts, the agent stops and
asks. When a run changed files but the agent offered no options, the card offers
**Merge it** and **Change something first** itself.

## Rank projects

In **Settings › Threads › Inbox project order**, rank the projects that matter
most. A ranked project's tasks come before every task of a lower project, in
the Needs you list and in the queue. Priority orders tasks inside a project.
