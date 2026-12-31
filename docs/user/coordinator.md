# Coordinator

The Coordinator is a map of the threads you pick. It shows what each one is
doing, and where a question waits for you, so you can follow many threads in one
place. It also lists what they changed, ready for you to push. It does not act on
its own.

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

## Write to a thread

Open its card and type in the box at the bottom. The message goes to that thread
as if you had opened it. You can also paste a picture or start a skill with `/`.
What you did not send stays in the box until you reload. If the card shows a
question, choose **Its work** first, or answer in your own words.

## Snooze a thread or set an alarm

Open a card and choose **Its work** if it shows a question.

- **Snooze** lets the thread sleep until the time you pick. Its card stays on the
  map, faded, with the time left.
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
press the button or tell the thread yourself. Open the lock of a project where
threads may push on their own. The lock needs Git 2.54 or newer on the computer
that runs T3 Code.

## Take a thread off the map

Drag its card back over the sidebar and let go, or right-click the thread in the
sidebar and choose **Take it back from the coordinator**. The thread itself does
not change, and its questions come to the Inbox again. A thread that you settle
leaves the map by itself.

The **Coordinator** button shows only when your T3 Code server supports the map.
