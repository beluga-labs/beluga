# Sentinels as bots — design (BLG-1790)

A sentinel is a small companion that works for you. It has a face, a name and a chat of its own. You tell it what you want in plain words, and it sets itself up. It reports back in its chat, asks when it needs you, and sleeps until you turn it on. Its steps, runs, data and limits are one level deeper, in **Details**.

The engine did not change. Triggers, steps, runs, kept numbers, access, limits, factory copies and the safety rules are the ones in [Sentinel](sentinel.md). This document covers what is new on top.

## 1. Who a sentinel is

| Field | What it is |
|---|---|
| `name` | What it does ("Morning brief"). As before |
| `bot` | What you call it, and how it looks: `{ name, species, tint, wears? }` |
| `madeBy` | The sentinel whose chat made it |
| `remember` | Days it keeps its runs (none or 0: everything) |

- **Names.** Each one gets a short name from the sea (Pearl, Echo, Kona). Nobody here has the same one. Click the name to change it. Your agent finds a sentinel by either name.
- **Looks.** Nineteen whales and dolphins, fourteen quiet colours, and eleven small things to wear. A new one gets the animal there are fewest of, in that animal's own colour unless many here have it. Click it to change any of them, or press **Surprise Me**.
- **What it wears** suits its job, by the words the job is told in: a hard hat for tests, headphones for an uptime watch, glasses for a brief (`wearsFor`). A new one puts it on when it gets its first job. After that only you change it.
- **From before.** A sentinel made before this gets a character when Beluga starts. Nothing else about it changes: not its steps, schedule, on or paused state, runs, numbers, or `updatedAt`. The character is worked out from its id, so your other computers give it the same one.
- **On an older factory.** A copy with no `bot` gets one from its id (`botOf`).

The code is in `src/core/sentinel/bot.ts` (pure and browser-safe).

## 2. The characters

They are small whales and dolphins that swim past. You see them from the side, and they look where they are going, never at you. One hand drew them all: a thin outline a shade darker than the animal, matte colours, small plain eyes, flippers left open at the top, and the curl where a smile begins. The silhouette, the fin, the mouth and the markings are each animal's own.

The drawings are data in `src/shared/creature/`, and the desktop app and the phone draw the same animal from it:

| File | What it holds |
|---|---|
| `rigs.ts` | Each animal: its body, fin, tail, flippers, pale side, markings, mouth and eyes, and where a hat sits |
| `palette.ts` | Each colour twice, for a light and a dark page. On dark, pale coats are a little deeper so they do not glare, and dark coats are lifted, with a lighter outline, so they do not sink into the page |
| `wears.ts` | What they wear, drawn once for all of them, and the words that pick it |
| `draw.ts` | One look and one mood as a list of layers, from back to front |

**Two sizes.** In a big place you see the whole animal. In a small one (beside a message, in the sidebar, on a tile) you see its face close up, in a little water of its own colour (`CreatureFace`).

**A look from a newer Beluga** that this one does not know is drawn plainer. The name stays (`lookOf`).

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
- **An offer**, once: when it first keeps numbers that no dashboard shows, it asks where you want them: on your dashboard, on your desktop, or not now. Beluga does that itself when you tap an answer.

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
| `file-added` | A file lands in a folder, once it has stopped growing | `folder`, `match?` (`*.pdf`, or several: `*.png, *.jpg`) |
| `app-opened`, `app-quit` | An app opens or quits | `app` |
| `battery-low` | The battery falls to a level | `percent?` (20) |
| `plugged-in`, `unplugged` | The charger goes in or out | |
| `disk-low` | Little disk space is left | `freeGb?` (10) |

- It works on macOS, Windows and Linux (`computer-probe.ts`). One that cannot watch says why.
- Nothing is looked at unless a sentinel that is on needs it.
- A folder that keeps secrets, and Beluga's own folder, are refused.
- Such a sentinel stays on its computer. It does not go to your other computers, and it cannot be made on a factory.
- The first time it watches Desktop, Documents or Downloads, macOS asks if Beluga may read that folder.

**In the window**, Details › Steps › what starts it shows these as cards, with the few fields each needs. A folder is picked with Choose…, and the files by kind (PDFs, pictures, spreadsheets) or by name.

### Connecting something that posts

A webhook's fields are steps to follow (`WebhookFields.tsx`). You say what posts: GitHub, Stripe, or anything else. Then it gives the two or three steps in order, each with what to open or copy, and it says when the first post came. While nothing has come yet, those steps are open, and a new one's plan has **Connect It**.

## 6. Memory

**Details › Memory** shows what a sentinel takes on disk by kind: reports and outputs, documents, numbers, and its chat.

**Remembers its runs for** a week, 30 days, 90 days, a year, or everything. Older runs go by themselves, with their files. These always stay: a run that goes or waits for you, the last five runs, and the last good one. Kept numbers stay on their charts.

- A new sentinel gets what suits how often it runs: 7 days for every few minutes, 30 for hourly, 90 for the rest. It can choose another when it sets itself up.
- One made before this keeps everything until you choose.

## 7. The window

- **Sentinels** is the pod: each one as itself, with its name, what it does, and the last thing it said. Who waits for you is first, with the answer right there. The sleeping ones are last.
- **A sentinel** opens on its chat.
- **Details**, beside the chat: Steps, Runs, Memory and Limits. Everything the old page had is there.

### Making one

**New Sentinel** (or ⌘N) opens a page of its own (`bot/NewOne.tsx`). You meet the next one, and a click brings another. There is one question and one box. Your words are all it needs:

- Under the box it says what it heard, in your words: when it starts, and the project you named (`bot/heard.ts`). Nobody is asked for a project.
- With more than one computer there is one more thing to pick: which one it runs on.
- Nine examples in three groups (at a time, when something happens, to keep a number). Point at one and the box shows how it is said. A click writes it there for you to change.
- **Every recipe** and **Build one step by step** are under them.

Then you are in its chat, where it sets itself up. Before it is turned on, a card over the message box shows the plan in three lines (**When**, **Does**, **Tells you**) with Try It Once and Turn On. The first visit is the same page, with what they are and **Suggest some for me**. The box over the pod is the quick way for one more.

## 8. Dashboards

- **Moving a tile.** Take it anywhere but its buttons. A copy follows the pointer, the others glide out of the way, and its place shows where it lands. Escape puts it back. ⌥ and an arrow moves the one in focus (`board/`).
- **Sizing it.** Drag its right edge, its bottom edge, or the corner. The menu's Width and Height do the same.
- **Who fills it** is the face in its corner. A click opens that sentinel's chat.

### On the desktop

**Put It on the Desktop** in a tile's menu lays it on the desktop with one click, in a small window that shows it as it is now. You can also ask a sentinel in its chat ("put that on my desktop"), or tap **On My Desktop** when it offers.

- The dashboard owns it: a tile's `desktop` says it lies there. It is this computer's only, and does not go along when a sentinel moves.
- `src-tauri/src/desk_tiles.rs` opens a window for each such tile from the snapshot the desktop widgets read (`~/.beluga/widgets/tiles.json`: words only, never a source or a key). The first goes top right and the next under it. Where you leave one is kept in `~/.beluga/desk-tiles.json`.
- The windows lie over the wallpaper and under every other window, on every Space. They hold still, and never take the keyboard.
- Drag one to move it. A click opens its dashboard. Point at it, or right-click, for small or wide and to take it off.
- macOS's own widgets ([Sentinel §10](sentinel.md)) stay as the other way.

## 9. The phone

From 1.84 (`SINCE.bots`) the phone's Sentinel list shows each one with its character, its name and its last words, and opens its chat. A question it asked is on the phone's Home with its answers. Its steps and runs are one tap further. An older computer sends no `bot`, and the phone shows the list it had.

## 10. Names in the code

The window says **Sentinel** for the section and calls each one by its name. The code keeps `sentinel` everywhere and says `bot` for the character, its chat and its voice.
