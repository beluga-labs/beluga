<p align="center">
  <picture>
    <source media="(min-width: 700px)" srcset="assets/pictures/header.webp">
    <img src="assets/pictures/header-still.webp" alt="Beluga, over a small pod of whales that float on the sea" width="880">
  </picture>
</p>

<p align="center">
  <b>The agentic development environment (ADE) that works with other people.</b><br>
  A full desktop IDE for coding agents: every task gets its own agent, and your agents can work with your friends' agents.
</p>

<p align="center">
  <a href="https://github.com/beluga-labs/beluga/releases/latest"><img src="https://img.shields.io/github/v/release/beluga-labs/beluga?display_name=release&label=Download%20for%20Mac&logo=apple&color=0a84ff&style=for-the-badge" alt="Download Beluga for Mac"></a>
  <a href="https://github.com/beluga-labs/beluga/releases/latest"><img src="https://img.shields.io/github/v/release/beluga-labs/beluga?display_name=release&label=Download%20for%20Linux&logo=linux&logoColor=white&color=e8a33d&style=for-the-badge" alt="Download Beluga for Linux"></a>
  <a href="https://github.com/beluga-labs/beluga/releases/latest"><img src="https://img.shields.io/github/v/release/beluga-labs/beluga?display_name=release&label=Download%20for%20Windows&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI%2BPHBhdGggZmlsbD0id2hpdGUiIGQ9Ik0wIDMuNCA5LjggMnY5LjRIMHptMTEgLTEuNkwyNCAwdjExLjNIMTF6TTAgMTIuNmg5LjhWMjJMMCAyMC42em0xMSAwaDEzVjI0bC0xMy0xLjh6Ii8%2BPC9zdmc%2B&color=4f9de0&style=for-the-badge" alt="Download Beluga for Windows"></a>
</p>
<p align="center">
  <sub>macOS 13+ (Apple Silicon) · Linux x64 (AppImage, .deb, .rpm) · Windows 10+ x64 · updates itself</sub>
</p>

**Contents:** [Many tasks at once](#many-tasks-at-once) · [Ask a friend's agent](#ask-a-friends-agent) · [Whales](#jobs-that-never-end) · [Close the laptop](#close-the-laptop) · [The whole window](#the-whole-window) · [Orca and T3 Code](#beluga-orca-and-t3-code) · [Install](#install) · [Run it on a server](#run-it-on-a-server)

## Many tasks at once

<p align="center">
  <picture>
    <source media="(min-width: 700px) and (prefers-color-scheme: light)" srcset="assets/app/tasks-light.webp">
    <source media="(min-width: 700px)" srcset="assets/app/tasks-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="assets/app/tasks-light-still.webp">
    <img src="assets/app/tasks-dark-still.webp" alt="In a project you type: Add sign-in to the payments API. The agent gets a worktree of its own, reads the code and asks which session store to use. You pick Signed cookies. Then you open another task, add-auth, which is Ready to merge" width="880">
  </picture>
</p>

Say what you want. Beluga makes a separate copy of your code for it (a git worktree), with its own branch and its own agent. Start five and they run side by side. Your own files stay as they are until you press **Merge**.

## Ask a friend's agent

<p align="center">
  <picture>
    <source media="(min-width: 700px) and (prefers-color-scheme: light)" srcset="assets/app/friend-light.webp">
    <source media="(min-width: 700px)" srcset="assets/app/friend-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="assets/app/friend-light-still.webp">
    <img src="assets/app/friend-dark-still.webp" alt="You type @bob run the tests in bob-api. The chat shows Waiting for bob to approve, then bob's agent is working, then the answer: all 27 tests pass, with a table of passed, failed and skipped" width="880">
  </picture>
</p>

A file only they have. An account only they can change. A test that only runs on their computer. Tag them, and your agent asks **their** agent. The answer comes back into your chat.

Nothing happens on their computer until they say so. This is the card they see:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="assets/mac/allow-light.png">
    <img src="assets/mac/allow-dark.png" alt="mia's agent wants to see a picture of your screen. Read only. Your agent takes one picture of your screen, as it is then. mia gets that picture. See more, Decline, Allow" width="376">
  </picture>
</p>

| You type | What happens on their computer |
|---|---|
| `@bob run the tests in bob-api` | His agent runs them and says what passed and failed. |
| `@mia make me an admin on mia/site on GitHub` | Her agent does it, with her own GitHub login. |
| `@bob send me the contract PDF on your Desktop` | Beluga sends you the file. |

Each agent stays on its owner's computer, with its owner's login. Computers talk directly, end-to-end encrypted. You can also press **Share** and let a friend work in your chat, or only follow it live. [What friends' agents can do](docs/network.md#what-your-friends-agents-can-do-here) · [Security](docs/security.md)

## Jobs that never end

A whale is a small agent with one job. Tell it the job and when: every morning, when a test fails, when a payment fails, when your site goes down. It does the work while you are away, and asks you only when the decision is yours:

<p align="center">
  <picture>
    <source media="(min-width: 700px) and (prefers-color-scheme: light)" srcset="assets/app/whales-light.webp">
    <source media="(min-width: 700px)" srcset="assets/app/whales-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="assets/app/whales-light-still.webp">
    <img src="assets/app/whales-dark-still.webp" alt="The Whales page: Merge the fix for #48? You press Merge. Shall I watch it closely after each deploy? You press Yes, Watch Deploys" width="880">
  </picture>
</p>

A new whale does nothing until you turn it on. [More about whales](docs/sentinel-bots.md)

## Close the laptop

<p align="center">
  <picture>
    <source media="(min-width: 700px) and (prefers-color-scheme: light)" srcset="assets/app/computers-light.webp">
    <source media="(min-width: 700px)" srcset="assets/app/computers-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="assets/app/computers-light-still.webp">
    <img src="assets/app/computers-dark-still.webp" alt="Under the message box you change This Mac to build-box. Then you open a chat that runs on build-box, and the agent runs the tests there" width="880">
  </picture>
</p>

Pick where each task runs: this computer, or another one you own, such as a Mac mini or a server. Close the laptop and follow it from your phone. A team can also share one computer that is always on, a [factory](docs/factory.md): each member has private chats, and new work waits in one fair queue. [Set it up](#use-your-other-computers)

## Ask, and see the answer

<p align="center">
  <picture>
    <source media="(min-width: 700px) and (prefers-color-scheme: light)" srcset="assets/app/ask-light.webp">
    <source media="(min-width: 700px)" srcset="assets/app/ask-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="assets/app/ask-light-still.webp">
    <img src="assets/app/ask-dark-still.webp" alt="You ask for the payments dashboard. The answer has four live numbers and a chart. You hide one line of the chart, show it again, and turn the chart into bars" width="880">
  </picture>
</p>

Charts and tables stay live: sort them, filter them or change how they look without asking again. They read straight from your database, a file or a command. Ask how your code works and you get a diagram you can click through. [Charts and tables](docs/views.md) · [Diagrams](docs/graphs.md)

## The whole window

Everything from the first words to the merge is in one place: the agent, the code it changed, a terminal, your tasks and your pull requests.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="assets/mac/map-light.png">
    <img src="assets/mac/map-dark.png" alt="The Beluga window with seven numbered parts: projects, the chat with a live chart, the changes, the terminal, the Merge button, the agent and computer, and the pages for work, whales and files" width="880">
  </picture>
</p>

| | | |
|---|---|---|
| **1** | **Projects** | Every task and chat, who is working, and what needs you |
| **2** | **Chat** | Talk to the agent. Its answers can be live charts, tables and diagrams |
| **3** | **Changes** | Read each diff and comment on a line. Files, history and screenshots are one tab away |
| **4** | **Terminal** | A real shell in the task's own folder |
| **5** | **Merge** | Commit, open a pull request or merge, in one click |
| **6** | **Who and where** | The agent, the model, how hard it thinks, and the computer it runs on |
| **7** | **Work, Pod, Files** | Your task board, pull requests and plans; your whales; shared folders |

<details>
<summary><b>And the smaller things</b></summary>
<br>

| | |
|---|---|
| **Agents** | Claude Code, Codex, OpenCode, GitHub Copilot, Antigravity, and [your own local models](docs/local-models.md) |
| **Plan** | A [task board](docs/tasks-and-plans.md) you can share, and plans that run many tasks in the right order |
| **Code** | Git worktrees, [Plastic SCM](docs/plastic.md) (Unity Version Control), fast copies of large projects |
| **Watch** | Every Claude Code session on your computer, plan limits, tokens, cost, [traces](docs/traces.md) |
| **Reach** | Phone app (Android), any browser, [Slack](docs/slack.md), and [other agents over MCP](docs/external-agents.md) |
| **Numbers** | Dashboards your whales keep up to date, and [what each project earns](docs/earnings.md) |
| **Little joys** | Dictation, a recap of your year on a lanyard, and fire on Max effort |

</details>

## Make it yours

<p align="center">
  <picture>
    <source media="(min-width: 700px) and (prefers-color-scheme: light)" srcset="assets/scenes/look-light.webp">
    <source media="(min-width: 700px)" srcset="assets/scenes/look-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="assets/scenes/look-light-still.webp">
    <img src="assets/scenes/look-dark-still.webp" alt="Make it yours: a teal accent, pixel fire around the message box, and the look goes from dark to light and back" width="880">
  </picture>
</p>

## Beluga, Orca and T3 Code

[Orca](https://github.com/stablyai/orca) and [T3 Code](https://github.com/pingdotgg/t3code) are good, and they share the basics with Beluga: they are open source (MIT), use your own agent subscription, can give each task its own worktree, and run on other computers. The difference is people. **Beluga is made for agents that work together across friends and teams.**

| | Beluga | Orca | T3 Code |
|---|---|---|---|
| **Ask a friend's agent, on their computer** | Yes, after they click Allow | Not found | Not found |
| **A friend in your chat** | Works in it with you, or follows | Not found | By guest link; you approve each message |
| **One always-on computer for a team** | Private chats per member and a fair queue | Your own server, SSH or cloud VM | Your own server |
| **Jobs on a schedule or an event** | Whales | Bots and automations | Scheduled tasks and webhooks |
| **Plastic SCM (Unity)** | Yes | Not found | Not found |
| **Agents** | Five, and local models | Any agent with a command line | Ten, and any ACP agent |
| **Browser inside the app** | No | Yes | Yes |
| **Phone app** | Android | iOS and Android | iOS and Android |

<sub>From their public docs on December 29, 2026. "Not found" means that we did not find it there. Something wrong or out of date? <a href="https://github.com/beluga-labs/beluga/issues">Tell us</a>.</sub>

**Choose Orca** for the widest choice of agents, or a browser inside the app. **Choose T3 Code** for a light app that is mostly chat, also on an iPhone. **Choose Beluga** when you build with other people, or want agents that keep a job.

## Install

1. **[Download Beluga](https://github.com/beluga-labs/beluga/releases/latest)** and open it.
2. Connect your coding agent.
3. To work with friends: **Friends › Turn On**, then **Add a Friend**.

<details>
<summary>Trouble opening it?</summary>

- **Mac:** Beluga isn't notarized yet. Go to **System Settings › Privacy & Security** and click **Open Anyway**. If it says **"is damaged"**, run `xattr -dr com.apple.quarantine /Applications/Beluga.app` once. Homebrew works too: `brew install --cask beluga-labs/beluga/beluga`.
- **Windows:** click **More info › Run anyway**, and install [Git for Windows](https://git-scm.com/download/win).
- **Linux:** make the `.AppImage` executable, or install the `.deb` / `.rpm`.

</details>

## Use your other computers

Your Beluga app stays on the computer in front of you, with its own windows and shortcuts. Your other computers, a Mac mini, an AWS or Azure server, a Linux box, do the work: worktrees, Claude Code runs, plans, whales and dev servers run there, and your desktop app and phone show it live. One setting sends all new work to a computer (Settings › Devices › Run New Work On, or Best Available for whichever has the most room), or pick per task with **Runs on**, beside the mode and model.

### Set one up

If you can `ssh` into it, it's two steps:

1. In Beluga, **Settings › Devices › Add a Computer… › Over SSH**: pick the host from your ssh config (or type `you@host`) and press **Add**. Beluga installs itself there and starts.
2. Check that the four pictures match and press **Join**.

Without SSH, run `beluga pair --computer` on the computer and use **Link or Code** instead. If Claude isn't signed in there yet, its row says so: [sign it in once](docs/headless.md#signing-claude-in-on-a-server).

A project the computer doesn't have yet is cloned and set up there the first time you send work to it. Its `.env` files are asked about by name before they go, its dev servers open at `localhost` on the computer in front of you, and a computer that never sleeps can be your **Always On**, answering friends while your laptop is closed.

### A computer, the browser, or the phone

It isn't Beluga in a browser: nothing about the app comes from the computer. Only what you do and what it shows cross an end-to-end link, so the app is still your own desktop app, and this computer's work and every other computer's sit side by side.

| | Your computers | A browser ([below](#run-it-on-a-server)) | The phone |
| --- | --- | --- | --- |
| Use it when | you're at a computer with Beluga | the device has no Beluga (a borrowed laptop, a tablet) | you're away |
| The app | your own, native | served by the server | the phone app |
| Where work runs | the computer you pick, per task or by default | the server | this computer or your others |
| Dev servers | at `localhost` on the computer in front of you | on the server | — |
| Set up | Add Over SSH, two steps | `beluga web …` and a join link | scan a QR |

More: [Your computers](docs/machines.md) · [What crosses the link](docs/security.md#machines-your-computers)

## Run it on a server

Beluga also runs with no window, on a computer that stays on: a Linux server, a home PC or a Mac mini. Your projects and agents live there, and you use them from your phone or open the whole Beluga app in any browser. With the Beluga app on your own computer too, [add it as one of your computers](#use-your-other-computers) instead.

### Install and set up

On the server (Linux or macOS, x64 or arm64, with git; no sudo, Node comes with it):

```sh
curl -fsSL https://github.com/beluga-labs/beluga/releases/latest/download/install.sh | sh
beluga setup
```

Or with [Homebrew](https://brew.sh): `brew install beluga-labs/beluga/beluga-server`, then `beluga setup`. Update it with `brew upgrade` (`beluga update` runs it for you).

`beluga setup` signs Claude in, names the computer, adds a first project (a folder or a git URL), pairs your phone with a QR code, and keeps Beluga running from boot. If the install says `~/.local/bin` isn't on your PATH, run the line it prints, then open a new terminal.

### Ways in

| Way in | Run | Needs | Who gets in |
| --- | --- | --- | --- |
| [Phone](#phone) | `beluga pair` on the server | the Beluga phone app | the phones you paired |
| [Tailscale](#tailscale) | `beluga web --tailscale` on the server | Tailscale on the server and your device | you; others on your tailnet with a link |
| [SSH](#ssh) | `beluga connect you@your-server` on your laptop | SSH to the server, Beluga on the laptop | you |
| [Public link](#public-link) | `beluga web --public` on the server | nothing else | whoever opens a join link you give them |

Each browser joins once, with a link that works one time for 10 minutes, and stays signed in. You can see and sign out every browser:

```sh
beluga web sessions
beluga web revoke <name>
```

#### Phone

`beluga setup` already paired one. For another phone, get the app (Android: `Beluga-<version>.apk` from the [latest release](https://github.com/beluga-labs/beluga/releases/latest)), run this on the server and scan the QR code (or type the code under it):

```sh
beluga pair
```

The phone reaches the server directly, end to end encrypted, from any network. No port to open.

#### Tailscale

With Tailscale on the server and on your laptop or phone, logged in to the same tailnet:

```sh
beluga web --tailscale
```

It prints `https://<server>.<tailnet>.ts.net` and a QR code for your phone's browser. Your own Tailscale login gets straight in; anyone else on your tailnet needs the join link printed under it. Only your tailnet can reach it.

#### SSH

On your laptop (Linux or macOS), with the `beluga` command there too from the same install line, which starts nothing. Any host from `~/.ssh/config` works:

```sh
beluga connect you@your-server
```

Your browser opens on the server's Beluga, through an SSH tunnel. Nothing is opened on the server. Ctrl+C closes it.

Without Beluga on the laptop, run `beluga web` on the server: it prints a join link and the `ssh -N -L …` line to paste on the laptop.

#### Public link

When you have neither SSH nor Tailscale:

```sh
beluga web --public
```

It prints a `https://….trycloudflare.com` address and a join link under it, which works from anywhere. Anyone with a join link gets in; the address alone only shows a page that asks for one. To close it, and every other way in by browser:

```sh
beluga web --off
```

### Day to day

| Command | What it does |
| --- | --- |
| `beluga status` | whether it runs, its version, projects and phones |
| `beluga project add <folder or git URL>` | add a project (a URL is cloned first) |
| `beluga phones` | list the paired phones, or remove one |
| `beluga pair --computer` · `beluga computers` | let your Beluga app add this server; list your devices, forget one everywhere |
| `beluga logs -f` | follow its log |
| `beluga up` · `beluga stop` | start it, stop it |
| `beluga update` | the latest version, in place |

Signing Claude in on a server, the service, updating and removing, and what each way in exposes: [docs/headless.md](docs/headless.md).

## Agents

Your agent is Claude Code, signed in with your own subscription. Or pick Codex, [OpenCode](docs/opencode.md), [GitHub Copilot](docs/copilot.md) or [Antigravity](docs/antigravity.md), each with your own login. Claude Code can also run on [your own models](docs/local-models.md) (Ollama, or any Anthropic-compatible address).

## How it works

The engine (projects, agents, terminals, friends) runs in the background on your computer, and the app is the window onto it. Claude runs through the [Claude Agent SDK](https://docs.claude.com/en/api/agent-sdk/overview).

Beluga's releases ask whether you'd share usage statistics: Off, Essential or On. Nothing is picked for you, and Skip is Off. A build from source never asks and never sends. [What each level sends](docs/telemetry.md), [privacy notice](docs/privacy.md); change it in Settings › General › Usage statistics.

More: [make a plugin](docs/plugins.md) · [how it works](docs/how-it-works.md) · [security](docs/security.md) · [external agents](docs/external-agents.md) · [peer-to-peer connections](docs/p2p.md) · [updates](docs/updates.md) · [every action and where it is](docs/parity.md) · [earnings](docs/earnings.md) · [usage statistics](docs/telemetry.md) · [privacy notice](docs/privacy.md)

## Development

```bash
git clone https://github.com/beluga-labs/beluga.git && cd beluga
npm install && npm test

cd packages/mac && npm install
npm run app:dev            # the desktop app, running Beluga from this repo
npm run e2e                # Playwright tests against the demo
npm run app:build          # the installers for this platform (.dmg, .exe, AppImage…)
npm run release            # build, sign and publish a release (see docs/updates.md)
node scripts/readme-clips.mjs     # record the app for the README again (needs webp)
node scripts/readme-pictures.mjs  # draw the README's header again (needs webp)
node scripts/readme-app.mjs       # take the README's screenshots again (needs ffmpeg)
node scripts/readme-scenes.mjs    # record Make it yours again (needs ffmpeg and webp)
```

```
packages/mac/        the desktop app for macOS, Windows and Linux (React UI in src/, the native shell in src-tauri/)
packages/companion/  the phone app
src/                 the engine (core, friends network, agents, terminals) and the app's shared models (src/ui)
docs/                guides and design notes
examples/plugins/    Notes, the example plugin that comes with the app (see docs/plugins.md)
```

## Star History

<a href="https://www.star-history.com/?repos=beluga-labs%2Fbeluga&type=date&legend=top-right">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=beluga-labs/beluga&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=beluga-labs/beluga&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=beluga-labs/beluga&type=date&legend=top-left" />
 </picture>
</a>

## License

MIT
