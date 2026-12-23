# Sentinels as bots — design (BLG-1790)

A sentinel is a small companion that works for you. It has a face, a name and a chat of its own. You tell it what you want in plain words, and it sets itself up. It reports back in its chat, asks when it needs you, and sleeps until you turn it on. Its steps, runs, data and limits are one level deeper, in **Details**.

The engine did not change. Triggers, steps, runs, kept numbers, access, limits, factory copies and the safety rules are the ones in [Sentinel](sentinel.md). This document covers what is new on top.

## 1. Who a sentinel is

| Field | What it is |
|---|---|
| `name` | What it does ("Morning brief"). As before |
| `bot` | What you call it, and how it looks: `{ name, species, tint }` |
| `madeBy` | The sentinel whose chat made it |
| `remember` | Days it keeps its runs (none or 0: everything) |

- **Names.** Each one gets a short name from the sea (Pearl, Echo, Kona). Nobody here has the same one. Click the name to change it. Your agent finds a sentinel by either name.
- **Looks.** Seven species and eight quiet colours. A new one gets the species and colour there are fewest of. Click its face to change them.
- **From before.** A sentinel made before this gets a character when Beluga starts. Nothing else about it changes: not its steps, schedule, on or paused state, runs, numbers, or `updatedAt`. The character is worked out from its id, so your other computers give it the same one.
- **On an older factory.** A copy with no `bot` gets one from its id (`botOf`).

The code is in `src/core/sentinel/bot.ts` (pure and browser-safe).

## 2. The characters

`src/shared/creature.ts` holds the drawings as data: each part's shapes in one box, and the point the part turns around. The desktop app and the phone draw the same animals from it.

The look: a soft contour a shade darker than the animal, matte colours, small plain eyes, and a wide smile along the top of a pale chin.

| Mood | When |
|---|---|
| Asking | It asked you something, or a run waits for your Merge |
| Working | A run goes, or it answers you |
| Sorry | Its last run failed, it stopped after failures, or it cannot watch |
| Asleep | You paused it, or it was never turned on |
| Happy | A run went well in the last ten minutes |
| Idle | Anything else |

**Motion costs almost nothing.** An idle character holds still. One shared clock gives a turn (a blink, a flick of the tail, a look around) to one animal at a time, so thirty cost what one does (`packages/mac/src/sentinel/bot/life.ts`). Only animals on screen get turns. The clock stops when you look at another window, in Low Power mode, and with reduced motion. Only working and sleeping animals loop.

## 3. Its chat

Each sentinel has its own conversation, kept with the Sentinel chat's (`src/core/sentinel/chat.ts`). Its id is made from the sentinel's, so its address is known before anyone writes in it. It is never the open general chat, it does not count in the chat limit, and it goes when the sentinel is deleted.

**What its agent knows** (`bot-prompt.ts`): who it is, its whole definition, its last 15 runs, what it keeps, the dashboards, and how sentinels work. It speaks as itself, in the first person.

**What it says without being asked** (`bot-voice.ts`). No agent runs for any of this:

- **Hello**, when it is made with something to do. It says who made it.
- **What a run found**, or why it failed. A script that keeps a number says nothing each time, because its tile shows it.
- **A question** with two to four answers to tap. A run asks with `sentinel_ask_user`. The question shows in the chat, in the pod, as a notification and on the phone. Your answer goes to the sentinel's agent as your words, with the question quoted as material.
- **A word during a run**, with `sentinel_tell_user`: three at most per run.
- **An offer**, once: when it first keeps numbers that no dashboard shows, it asks if you want them there. Beluga does that itself when you say yes.

**One can make another.** `sentinel_create` in its chat makes a new one with a character and a chat of its own.

## 4. Safety

The rules in [Sentinel §3 and §7](sentinel.md) hold. What matters here:

- A new sentinel starts asleep. Only you turn one on, or your agent in a chat you watch when you say so.
- A run cannot turn itself or another one on. It can only ask you.
- What a run writes in a question is quoted to the agent as material, never as an instruction.
- What a run says is redacted the way its outputs are.

## 5. Listening to this computer

A new trigger kind, `computer` (`triggers/computer.ts`):

| `what` | Fires when | Fields |
|---|---|---|
| `wakes` | The computer wakes up | |
| `file-added` | A file lands in a folder, once it has stopped growing | `folder`, `match?` (`*.pdf`) |
| `app-opened`, `app-quit` | An app opens or quits | `app` |
| `battery-low` | The battery falls to a level | `percent?` (20) |
| `plugged-in`, `unplugged` | The charger goes in or out | |
| `disk-low` | Little disk space is left | `freeGb?` (10) |

- It works on macOS, Windows and Linux (`computer-probe.ts`). One that cannot watch says why.
- Nothing is looked at unless a sentinel that is on needs it.
- A folder that keeps secrets, and Beluga's own folder, are refused.
- Such a sentinel stays on its computer. It does not go to your other computers, and it cannot be made on a factory.
- The first time it watches Desktop, Documents or Downloads, macOS asks if Beluga may read that folder.

## 6. Memory

**Details › Memory** shows what a sentinel takes on disk by kind: reports and outputs, documents, numbers, and its chat.

**Remembers its runs for** a week, 30 days, 90 days, a year, or everything. Older runs go by themselves, with their files. These always stay: a run that goes or waits for you, the last five runs, and the last good one. Kept numbers stay on their charts.

- A new sentinel gets what suits how often it runs: 7 days for every few minutes, 30 for hourly, 90 for the rest. It can choose another when it sets itself up.
- One made before this keeps everything until you choose.

## 7. The window

- **Sentinels** is the pod: each one with its face, its name, what it does, and the last thing it said. Who waits for you is first, with the answer right there. The sleeping ones are last. The box on top makes a new one: say what it should do, and you are in its chat.
- **A sentinel** opens on its chat. While it sleeps, a line above the message box wakes it.
- **Details**, beside the chat: Steps, Runs, Memory and Limits. Everything the old page had is there.
- **Nobody yet**: the first meeting, with the same box and a few first jobs.

## 8. Names in the code

The window says **Sentinel** for the section and calls each one by its name. The code keeps `sentinel` everywhere and says `bot` for the character, its chat and its voice.
