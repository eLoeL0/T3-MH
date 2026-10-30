# Inbox

The Inbox lets you hand many tasks to agents at once and deal with them one
decision at a time. Each task runs as its own thread in its own worktree. A
thread comes back to the Inbox when it finishes, fails, or needs your answer, so
you do not have to watch agents work.

## Open the Inbox

Choose **Inbox** at the top of the sidebar, press `Mod+Alt+Shift+I`, or choose
**Open Inbox** in the command palette. The number beside the sidebar button is
how many threads need you. It turns amber when one of them is urgent.

The tabs are **Needs you**, **In progress**, **Later**, and **Done**. A thread
stays in Needs you until you mark it done, the same way an unsettled thread
stays in the sidebar. Urgent threads sit above the rest under their own heading.

## File tasks

Press `N` in the Inbox or choose **New task**. Pick the project, a priority, and
whether the task runs in a new worktree or in the project folder. Paste a list
and each item can become its own task.

Filed tasks wait in a queue on the machine that runs them. At most three run at
once, and the rest start in order as slots free up. Change the limit in
**Settings › Threads › Inbox tasks running at once**. An urgent task, or one you
start with **Start now**, does not wait for a slot. A task that cannot start
shows the reason in Needs you and waits for you to try again.

Filed tasks ask the agent to end with a short bold summary and numbered options,
so its answer fits on one card.

## Answer a card

The card shows what the agent did and what it needs. Use the keys on the card:

- `1`–`9` pick an option, approve or decline a request, or answer a question.
- `R` replies in your own words. `E` marks the thread done. `L` snoozes it.
- `P` sets the priority. `Enter` or `O` opens the full thread.
- `J` and `K` move between threads. `Z` undoes the last action.

Option picks and replies wait three seconds before they send, so `Z` can take
them back. Answers to approvals and questions send at once, because the agent is
waiting on them. After each answer the next card opens. `E` never approves anything: approvals
and questions only take a number.

## Rank projects

In **Settings › Threads › Inbox project order**, rank the projects that matter
most. A ranked project's tasks come before every task of a lower project, in
the Needs you list and in the queue. Priority orders tasks inside a project.
