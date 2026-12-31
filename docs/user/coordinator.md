# Coordinator

The Coordinator is a map of the threads you pick. It shows what each one is
doing, and where a question waits for you, so you can follow many threads in one
place. It also lists what they changed, ready for you to push. The coordinator
itself is an agent. It brings your words to the right thread, decides the small
things, and puts each other question into plain words for you.

## Open the map

Choose **Coordinator** at the top of the sidebar, press `Mod+Alt+Shift+C`, or
choose **Open Coordinator** in the command palette. The number beside the
sidebar button is how many questions wait on the map. Choose **Threads** to go
back to your last thread.

## Put a thread on the map

- Point at a thread in the sidebar and choose the plus.
- Or drag it from the sidebar onto the map. A selection, or a whole group, moves
  together.
- Or right-click the thread and choose **Give it to the coordinator**.

The thread keeps running as before. It stays in the sidebar, with a small
crown.

## Answer a question

Open the card where a question waits. The question and its options are beside the
card. Choose an option, or answer in your own words.

A thread on the map asks you there, not in the [Inbox](./inbox.md). The Inbox
says how many questions are with the coordinator, and **Go there** opens the
map.

**Later** (`L`) only puts the question at the end of the line. **Snooze** (`S`)
hides it until the time you pick.

The coordinator first reads the question and writes it again, short and in plain
words. This usually takes under a minute, and you can read the thread's own words
at any time. A permission also says what the command does and whether you can undo
it. Each question uses a few short turns of your subscription. A thread on another
computer keeps its own words.

A thread that finished its work and only offers what could come next shows
**What next?** instead of **Needs you**. It does not count as a waiting question.

## What the coordinator answers alone

The coordinator decides small things, and the thread goes on. It does that only when
the answer stays inside a task that you gave, can be undone, and does not change what
you get in the end. For example: which part comes next, what to check first, whether
to go on with the rest, or what a rule or an earlier answer of yours already says.

**Decided**, at the top of the page, lists each of these answers with the reason.
**Take back** tells the thread what to do instead. The thread may have worked on the
old answer already, so look at the list now and then. After three answers in a row
without a word from you, the next question comes to you.

Permissions, money, messages to people, deleted or live data, pushes, taste, access,
and legal questions always wait for you.

## How finished work is checked

When a thread on the map says that its work is finished, a second agent looks at the
result. It never saw the chat, so it gets only your words and what changed. It runs
the tests, opens the page, takes pictures, and changes nothing. You see it beside the
coordinator while it works. If the thread also asks what to do with the work, such as
to merge it, that question comes to you after the check, with the result beside it.

Faults go back to the thread, all together. After three rounds with faults, the
question comes to you: mend them once more, or take the work as it is. A thread that
stops while its own list still has open tasks is told to go on.

Each check is a full agent turn of your subscription. Two run at once, and 30 a day at
most. After that, the coordinator's card asks if you want more. Only work that a thread
finished after the update, and that changed files, is checked. It needs Claude, and
does not cover threads on another computer.

A strict check of permissions runs as a trial. It tries to prove that a command does
harm, and **Rules** shows what it would do beside what you did. It never allows
anything.

## Rules

Open the coordinator's card and choose **Rules** to:

- write a rule, for example "never delete a branch without asking me", or forget one
- see and remove what the coordinator keeps in mind
- turn off **Decide the small things**, **Check finished work**, or the plain words too
- choose how many checks a day may run

## Write to a thread

Open its card and type in the box at the bottom. The switch below your words says
who gets them:

- **Coordinator** makes a clear message of your words and sends it to the thread.
  It uses a turn of its own, and takes a little longer.
- **Direct** sends exactly your words.

An order to push and words for a thread on another computer always go direct. If
the coordinator could not pass on your answer to a question, the question comes
back and says why. What you did not send stays in the box until you reload.

## Talk to the coordinator

Type in the box at the bottom of the map. You need not name the thread: the
coordinator finds it, or asks which one you mean. It can also start a new thread
or tell you how a thread is doing. It cannot allow a permission, push, or tell a
thread to push.

You can add pictures here and in the box of a thread. The coordinator sees them,
and the thread gets them together with its message.

Open the coordinator's card to read the chat, and to choose its model and
effort.

## Snooze a thread or set an alarm

Open a card and choose **Its work** if it shows a question.

- **Snooze** lets the thread sleep until the time you pick. Its card leaves the
  map and comes back to its place when the thread wakes, or earlier if it needs
  you. Until then you find it in the sidebar.
- **Set alarm** is the clock in the message box. It lets the thread sleep and
  sends what you typed when it wakes.
- **Wake me with an alarm** rings on this device when the thread finishes or
  needs you.

You can also right-click a card for the same menu as in the sidebar.

## Changes and the lock

**Changes**, at the top of the page, lists what your threads finished in each
project: what changed, why, what was tested, and how far it got. A change is
ready, on dev, or live. When you push one, its thread gets a message from you and
does the push. You can take that message back for a few seconds. Production asks
you a second time, because your customers see it.

A locked project keeps its threads from pushing to dev or production until you
press the button or tell the thread yourself, for example "push it to dev". Your
word counts only for the place you name, until you ask that thread for something
new, and for 12 hours at most. "Continue" or "are you done?" asks for nothing new.
"Push it tomorrow" or "push it when the client agrees" is not an order yet. Open
the lock of a project where threads may push on their own.

The lock stops mistakes, not an agent that works around it on purpose. For that,
protect the branches at your Git host too. It needs Git 2.54 or newer on the
computer that runs T3 Code, and does not cover an OpenCode server that you started
yourself.

## Take a thread off the map

Drag its card back over the sidebar and let go, or right-click the thread in the
sidebar and choose **Take it back from the coordinator**. The thread itself does
not change, and its questions come to the Inbox again. A thread that you settle
leaves the map by itself.

The **Coordinator** button shows only when your T3 Code server supports the map.
