# Beluga in a browser

The daemon can serve the whole Beluga UI, the same React app the Mac shows, to any browser: on the
computer it runs on, through an SSH tunnel, Tailscale or a public link. This note is how that works
and what the app's native bits become in a browser. How to use it on a server:
[docs/headless.md](headless.md).

## The web port

`beluga web` opens a second listener beside the token socket the Mac app and tools use
(`src/daemon/web.ts`, `web-access.ts`):

- **Where**: `127.0.0.1:7777` by default, a fixed port so an SSH line stays the same
  (`ssh -L 7777:127.0.0.1:7777 box`). `--listen host:port` picks another address or port;
  `--allow-host name` adds a host name the page may be reached by (a Tailscale or tunnel name).
  It reopens at every start of the daemon until `beluga web stop` or Settings › Advanced › Web
  access, turned off (`~/.beluga/web.json`). An address others reach over plain http
  (`0.0.0.0`, a LAN address) is refused unless `--insecure-http` says so; Tailscale's `100.x`
  addresses are fine (see docs/security.md, Web access).
- **What**: the built UI (`packages/mac`'s `vite build`: `BELUGA_WEB_ROOT`, a packaged `web/`
  beside the engine, or the repo's `packages/mac/dist`). Hashed assets are cached for a year,
  everything else is revalidated; text goes br or gzip. Never a dotfile, a folder listing, a path
  out of the root, or Beluga's own files; Beluga's home is refused as a root.
- **The socket**: `/ws` hands a browser's socket to the daemon's own accept path, the one the Mac
  app uses, with the hello's token never read. The daemon's token never reaches the browser
  (`/__beluga/endpoint` only says `{ web: true }`; the page then connects to its own origin).
- **Checks**: the Host header must be a loopback name, an IP address or an allowed host (no DNS
  rebinding of 127.0.0.1); `/ws`, `/join`'s POST and `/upload` need the page's own Origin; every
  answer says `nosniff`, `no-referrer` and may not be framed, and the app's files come with the
  Mac app's content security policy.

## Installing it

The page is an installable web app (Add to Home Screen on a phone, Install or Add to Dock on a
computer): `packages/mac/public/manifest.webmanifest` opens it standalone with Beluga's icon
(`public/icons/`, made from the app's own). Only the manifest and the icons are served without a
session. It is one app for both modes: it starts in Full Beluga, or in Companion for who chose that in this browser.

- **Asking** (`packages/mac/public/web-app.js`, its types and words in `src/shared/web-app.ts`). A card offers it once, on a second visit
  and on Overview (or Companion's Home) only. It's always in Settings: Advanced › Web access, or Companion's Settings.
  Chrome asks by itself; for an iPhone the sheet shows the steps. On a `trycloudflare.com` address it says first that
  the address changes, and where the one that stays is.
- **Its worker** (`public/sw.js`) keeps the page's code on the phone: files named by what's in them (the few without a
  hash in their name get `?v=`, `src/daemon/web-shell.ts`), so an update brings only what changed and no start mixes two
  versions. It keeps the two pages as last served too. At a start, what is the same for everyone (colours, the
  starting dots) is drawn from the phone at once; then the page goes on with the computer's fresh answer, a new
  version's code included. With no answer in 1.2 s, or no signal, it goes on with the kept page: Full Beluga says that
  it reconnects, and Companion shows what its screens last showed.
- **What the worker never keeps**: the state, messages, files you opened, downloads, plugins' pages, the doors. Only
  GETs of the two pages and their code go through it.
- **The door comes first.** Each page says until when this browser's session is open (`x-beluga-until`); after that
  nothing kept is shown, also with no signal. A 401 from the computer empties everything the worker kept, and the
  page loads again at the door, which clears the browser's storage too (the password page clears what the screens last showed).
- **Measured** in a phone-sized Chromium started cold, with 60 ms there and back and 10 Mbit/s: first paint 0.09 to 0.10 s (0.43 s without
  the worker), usable after 0.50 s (0.68 s).

### Notifications with the page closed

Settings › Advanced › Web access › Notifications here, or Companion's Settings › Notifications. The browser asks you
only then. On an iPhone it works for the app on the Home Screen only.

The computer sends them itself (`src/daemon/web-push.ts`), with Web Push: to the browser maker's service (Google, Apple,
Mozilla or Microsoft), which wakes the browser. No server of Beluga's is between. What they say is encrypted to that one browser. They
follow the phone app's rules (`src/companion/push.ts`): nothing while you're at the computer, and the switches and Do Not
Disturb chosen in Companion there. A tap opens the exact chat or request, in the mode this browser starts in. The icon shows how many
things need you, where the browser can.

- `GET /push` gives the key to subscribe with, `POST /push` takes this browser's subscription (`{subscription, prefs}`) or `{off: true}`.
  Both need the session, and the POST the page's own origin.
- Kept in `~/.beluga/web-push.json` (0600): this Beluga's key, made once, and each browser's subscription with its session.

## Browser sessions

Each browser is a device of yours, like a phone (`src/daemon/web-sessions.ts`, `web-join.ts`):

- `beluga web` (or Settings › Advanced › Web access › New Link) gives a **join link**,
  `http://127.0.0.1:7777/join#<128-bit secret>`: one use, 10 minutes. The secret is in the
  fragment, so it never reaches a server log or a Referer.
- The join page clears the fragment from the address bar at once, then trades the secret (a
  same-origin JSON POST, rate-limited: 10 wrong tries per address and 50 in all per 10 minutes)
  for a **session cookie**: `HttpOnly`, `SameSite=Strict`, `Path=/`, and on https `Secure` with the
  `__Host-` prefix. Only its SHA-256 is kept, in `~/.beluga/web-sessions.json` (0600), with the
  browser's name (browser and OS from its User-Agent), when it joined and when it was last seen. A
  browser not seen for 90 days (30 with a password set) has to join again.
- **The password** (`src/daemon/web-password.ts`, `web-join.ts`, its pages in `web-door-page.ts`):
  optional for this computer and the tailnet, needed by the public link. With one set, a link asks
  for it before it lets a browser in (`POST /join {secret}` answers `{password: true}`, and the page
  shows the field), and a browser let in before is **locked** until it gives it (`POST /unlock`).
  A browser locks after 12 hours away, and 7 days after the password was typed even while open (a
  timer looks each minute and cuts its socket, code 4401). Setting a new one locks every browser;
  removing it signs every browser out. What it protects against: docs/security.md.
- **Signing out** from the browser itself: Settings › Advanced › Web access › This browser
  (`POST /sign-out`), for a computer that isn't yours.
- A used link opened again in a browser that is let in just opens Beluga.
- A new browser, and wrong passwords that used up a link or made a browser wait, raise a notice on
  the computer (`src/daemon/web-notices.ts`).
- Without a valid cookie (or with a locked browser's) the web port serves only the **Ask for a link** page (the password page) (and 401s), never the
  UI's files, and refuses the socket.
- **Revoking** one (`beluga web revoke <id or name>`, or Remove in Settings › Advanced › Web
  access) forgets it and closes its sockets at once (code 4401); its page reloads into the Ask page.
- The `web.*` API (`src/ipc/web-api.ts`): `web.link`, `web.sessions.list`, `web.sessions.revoke`,
  `web.stop`, `web.public`, `web.tailscale`, `web.password.set`, `web.password.clear`, `web.password.suggest`, `web.download`. A browser is a `web` screen: it may list browsers and download, but
  links, revokes, the password and closing the port are the app's and the command line's. The CLI is
  `src/web-cli.ts`.

## Reaching it from elsewhere

- **Through SSH** (`beluga connect user@host`, `src/cli/connect.ts`): run on the laptop. It asks
  the server for a join link over ssh (`beluga web link`, starting Beluga there first when it isn't
  running), opens `ssh -N -L 127.0.0.1:<free port>:127.0.0.1:7777 host`, and opens the browser at
  its near end. The tunnel comes back when it drops; Ctrl+C closes it. The host goes to ssh as
  typed, so aliases, users, ports and keys from the ssh config apply. Nothing is opened on the
  server. Without Beluga on the laptop, `beluga web` on the server prints the plain `ssh -N -L`
  line to paste.
- **On your tailnet** (`beluga web --tailscale`, `src/daemon/reach/tailscale.ts`): reads this
  machine's name and login from `tailscale status --json`, then runs `tailscale serve --bg
  --https=443 http://127.0.0.1:7777` (Serve, never Funnel: only the tailnet reaches it) and prints
  `https://<box>.<tailnet>.ts.net` with a QR for a phone's browser. Your own Tailscale login (this
  machine's owner, BLG-655) gets in without a join link (with a password set it still gives that); anyone else on the tailnet needs one; on a
  tagged machine nobody's login is trusted. The `Tailscale-User-Login` header is believed only on
  requests from loopback (tailscaled), under the ts.net name, while Serve is on; another local
  account on a shared box could forge it, so on such a box use join links. Missing Tailscale, a
  logged-out one, Serve needing an operator (`sudo tailscale set --operator=$USER`) or HTTPS
  certificates being off each get a one-line fix. Reopened at every start until `--off`, which runs
  `tailscale serve --https=443 off`.
- **A public link** (`beluga web --public`, `src/daemon/reach/public.ts`): a Cloudflare quick
  tunnel (the cloudflared the rooms and the phone relay use) to the web port. It prints the
  `https://<name>.trycloudflare.com` address and a join link under it, and says plainly what that
  exposes: **anyone with a join link and the password gets in**. It needs a password first (the
  command asks for one); one left on from before there were passwords opens, and answers every request with
  a page that says to set one. Plain http is sent to https. The address alone shows only the Ask for a link
  page. The web port answers to that name only while the tunnel is up. Wrong join links through it
  are limited harder (5 per visitor, by Cloudflare's `CF-Connecting-IP`, and 20 in all per 10
  minutes; a good link always works). When cloudflared stops or its name stops answering, a new
  tunnel opens (more slowly each time it fails) and its new address shows in `beluga status`
  and `web.sessions.list`. It is reopened at every start until `beluga web --off`.
- **A public address that stays** (`beluga web --funnel`, BLG-2006, `src/daemon/reach/tailscale.ts`): Tailscale Funnel at
  the same `https://<box>.<tailnet>.ts.net`, open to the whole internet, for a phone without Tailscale. It needs a free
  Tailscale account on this computer only. It's as public as the Cloudflare link, so it has the same gate: no password,
  no opening; the same strict limits for wrong links (per visitor by `X-Forwarded-For`, which tailscaled writes itself);
  plain http goes to https. tailscaled marks these requests (`Tailscale-Funnel-Request`) and gives them no login, but an older
  one may not, so while Funnel is on every request under the `ts.net` name counts as public and no login is believed. A request
  with that mark counts as public also when Beluga only turned Serve on. Serve and Funnel share the address: one takes the other's
  place. Funnel not allowed yet, certificates off, shields up or a missing operator each give a one-line fix.
- **In the Mac app**: Settings › Advanced › Web access, off by default. One switch, then Reached
  from: This computer only, Tailscale and Public, steady address (offered when Tailscale is installed and logged in, `web.ways`) or
  Public link; the address, New Link with the link as a QR and Copy, and the browsers let in, each
  with Remove.
- **Off**: `beluga web --off` closes the web port, the public link and Tailscale Serve or Funnel
  (`web.stop`), and they stay closed across restarts.

### Connect a phone

Settings › Devices › Phone (and › Advanced › Web access) › **Connect a Phone…** has the two ways there are: with the
Beluga app, which pairs as ever (docs/companion.md), and in the phone's browser. The second is one run in the daemon
(`src/daemon/web-connect.ts`, BLG-2008), so closing the sheet or reloading the window changes nothing; every screen only
shows `webConnect` from the shared state, and `beluga web phone` tells the same in a terminal.

1. **The password**, when there is none: one is ready, to take or change. It's shown again while the phone asks for it,
   only in the window it was chosen in.
2. **A way in.** Funnel when it's on, else a Cloudflare quick tunnel, in the steps it really has: getting `cloudflared`
   (the first time, with the megabytes so far), opening the tunnel, waiting until its new name answers. Each says how long
   it usually takes: the middle of the last five runs here (`~/.beluga/web-connect-times.json`). The name is asked of
   public name servers first, all of them, and of this network's own last: one asked too early remembers for minutes that
   there is no such name, also for a phone on the same Wi-Fi.
3. **The code.** Its link is made new a minute before its ten are over, so the code on the screen always works. After
   half an hour with no phone, it stops.
4. **The phone.** The pages before Beluga show the same three steps (Open, Password, Home Screen), and the computer's
   sheet follows: the password is asked for, was wrong, the phone is in, Beluga was opened from its Home Screen. A link opened inside
   another app, which can't add to the Home Screen, isn't used up there: it says to open it in Safari or Chrome.

**What doesn't work is tried again by itself**, with the reason: no internet (goes on as soon as it's back), the download
didn't come, Cloudflare is slow, or it asks to wait (it opens only so many quick tunnels for one network in a while: a
minute, then longer). After three tries it also says the one thing to do. A download is kept beside its place until it's
whole, so one that broke off is never run.

**The way in goes by itself.** A tunnel opened for a phone (`phone` in `web.json`) isn't the Public link you turn on
yourself. It closes once no browser that is let in depends on it: each of them has reached this computer directly (`onDirect`), and an
iPhone's app was opened from the Home Screen, or an hour went by. It's opened again at a start only while a phone still needs it.

**An iPhone's icon** starts an app with a storage of its own, without what Safari was let in with. So the manifest that a let-in Safari
gets names a start address with a token (`src/daemon/web-handover.ts`): good once, for a day, kept as a hash. The app
trades it (`POST /home`, only when it runs from the Home Screen) for a session of its own, and takes it out of the address. That session is as open as
Safari's was, for no longer after the password was typed, then locks by its own use; it goes when Safari's is removed. A token used after
Safari locked opens at the password. An Android phone shares its browser's storage and gets the plain
manifest. Opening from the Home Screen also tells the computer that the phone is all set.

### Straight to your computer

A browser that came by the public link needs it once (BLG-2007, `src/direct/`). Cloudflare brings Beluga's page; then the
phone and the computer connect to each other, and the tunnel closes. The phone keeps the page, so it opens from there, and
it finds the computer by itself wherever either of them is. Nobody has an address to keep.

```beluga-graph
{"title": "From a link for one visit to a connection that stays", "direction": "right",
 "nodes": [
  {"id": "page", "type": "client", "label": "Beluga on the phone", "sublabel": "kept by its worker · sw.js", "group": "phone"},
  {"id": "link", "type": "service", "label": "/link.js", "sublabel": "packages/mac/src/direct", "group": "phone", "emphasis": true},
  {"id": "phone", "type": "group", "label": "Your phone"},
  {"id": "cf", "type": "external", "label": "Cloudflare tunnel", "sublabel": "the first visit only"},
  {"id": "meet", "type": "external", "label": "Meeting points", "sublabel": "open Nostr relays · sealed words"},
  {"id": "direct", "type": "service", "label": "Direct", "sublabel": "src/direct/direct.ts", "group": "pc", "emphasis": true},
  {"id": "web", "type": "service", "label": "Web port's server", "sublabel": "sessions, password, pages", "group": "pc"},
  {"id": "pc", "type": "group", "label": "Your computer"}],
 "edges": [
  {"from": "page", "to": "cf", "label": "link, password, the page", "kind": "call"},
  {"from": "cf", "to": "web", "kind": "call"},
  {"from": "page", "to": "link", "label": "every request and socket", "kind": "call"},
  {"from": "link", "to": "meet", "label": "offer", "kind": "async"},
  {"from": "direct", "to": "meet", "label": "answer", "kind": "async"},
  {"from": "link", "to": "direct", "label": "WebRTC, encrypted end to end", "kind": "data"},
  {"from": "direct", "to": "web", "label": "a connection of that browser's", "kind": "call"}],
 "steps": [
  {"title": "1. Once over the link", "text": "The browser is let in as ever, with the link and the password. It makes a key that can't leave it, and the two agree on a secret.", "focus": ["page", "cf", "web"]},
  {"title": "2. Finding each other", "text": "The phone leaves a sealed, signed offer at a few meeting points. The computer, which listens there, answers.", "focus": ["link", "meet", "direct"]},
  {"title": "3. Straight", "text": "They connect to each other. Each request is a connection of the same web server, so the sessions, the password and removing work the same.", "focus": ["link", "direct", "web"]}]}
```

- **The first visit** gets everything Beluga starts with in one answer (`src/daemon/web-pack.ts`, `public/ready.js`), with its
  progress: Cloudflare's quick tunnel refuses more than some 200 requests at a time, and the page asks for more files than that.
- **Becoming known.** `POST /__beluga/direct` from Beluga's page over the public link, with the browser's public key. It
  counts once it has worked: the worker has the page and its code, a connection came about, and `…/direct/kept` was said
  over it. Only then does the tunnel count as not needed (`findsUs`).
- **Meeting points** (`meeting.ts`, `points.ts`) pass on a few words that they don't keep. They belong to volunteers, and there is
  no account and no Beluga server in this. So any may be gone tomorrow, and none should carry all Belugas: each computer picks by chance,
  stays at three that passed on a word of its own, and then only listens. It looks whether they're there every ten minutes, and after
  a sleep or a change of network, and tells each phone which they are. A phone that gets no answer in three seconds asks at all it
  knows, then less and less often, and never while nobody looks at the page. When the computer is off, the phone waits and listens; the
  computer says once that it's back (`here`), and the phone calls. `BELUGA_MEETING` (wss:// addresses) puts others first. Nothing goes there while no
  browser is known.
- **The way around.** Some networks let nothing straight through (strict offices, some carriers). When they heard each other and
  aren't connected after 3.5 s, the computer opens a tunnel, tells the phone its name in a sealed word, and they meet at
  `/around/<id>` with each message sealed (`Lane`), so Cloudflare carries what it can't read. That tunnel is the quick tunnel any computer may open
  with no account, so it costs nobody anything; there is no relay of Beluga's. It closes two minutes after the last
  phone left. A phone remembers that it needed it.
- **The worker in this mode** (`sw.js`, `direct`) asks the old address for nothing: pages are the kept ones, code comes from its
  store, and the rest goes to the page, which has the connection. When a page may not show (the password is due), a small one
  connects and the computer says what's next. Removed, it says so, and everything kept is gone.
- **Plugins' frames** have no origin, so neither the worker nor the connection reaches them. While one shows, the computer lends
  an address for frames alone (`Direct.borrow`), for three minutes at a time. What a plugin's page loads then passes through
  Cloudflare, which could read and change it, as on the public link: this is the one thing that doesn't stay between the two.
- **WebRTC on the computer** is `node-datachannel` (libdatachannel), loaded when a phone first asks. Where it can't be, the way around is left.

### The start page

A fixed address, `https://beluga-labs.github.io`, where a phone opens Beluga (BLG-2009). Its source is `packages/start`. It holds
nothing but Beluga's published code: no account, no server of Beluga's, nobody's data. **Code comes only from that site, and a
computer only ever sends data.**

```beluga-graph
{"title": "Who sends what", "direction": "right",
 "nodes": [
  {"id": "site", "type": "external", "label": "The start page", "sublabel": "GitHub Pages, public source"},
  {"id": "phone", "type": "client", "label": "The phone", "sublabel": "keeps the code and its keys", "emphasis": true},
  {"id": "mac", "type": "service", "label": "Your computer", "sublabel": "src/daemon, src/direct"},
  {"id": "points", "type": "external", "label": "Meeting points", "sublabel": "open relays, sealed words"}],
 "edges": [
  {"from": "site", "to": "phone", "label": "code only", "kind": "flow"},
  {"from": "phone", "to": "points", "label": "where are you?", "kind": "async"},
  {"from": "mac", "to": "points", "label": "here", "kind": "async"},
  {"from": "mac", "to": "phone", "label": "data only", "kind": "data"}]}
```

1. **The code.** `https://beluga-labs.github.io/?c#…` holds a join link's one-time word and the fingerprint of the computer's key
   (`src/direct/code.ts`). What is after the `#` is never sent to the site. Nothing has to be opened first, so the code shows at once.
2. **Finding each other.** The phone calls at the meeting points, sealed with the code's word, and believes only an answer signed by the key
   in the fingerprint. Then the two connect as in "Straight to your computer", or go around through a tunnel when the network
   lets nothing through. Until the password is given, that line reaches the door alone (`new:` sessions in `src/direct/direct.ts`).
3. **The password** is always asked. Then the two agree on a secret of their own on the same line, and the code is worth nothing.
4. **Beluga's code.** The computer says which build it runs. The phone gets that build from the site, checks each file against the
   build's list, and keeps it. The next start opens from the phone.

- **When it's used.** Connect a Phone asks the site whether it has this Beluga's build. If not (built from source, Beluga Pre, the site
  can't be reached, or your own meeting points are set with `BELUGA_MEETING`), it makes a Cloudflare link by itself, as above.
- **The worker** (`src/sw.ts`) serves the published files and hands the rest to the page's connection. What comes back
  is made into data first (`src/data.ts`): a script, a style or a worker is refused, and something opened as a page is saved as a file.
- **Plugins.** Their pages work, in frames over a borrowed tunnel. A mod, which is code inside Beluga's own page, doesn't run here.
- **Several computers.** Each has its own key, secret and data on the phone. One is open at a time; opening another
  empties what Beluga's page kept, and every tab goes along. Notifications come from the one that is open. Settings › Advanced › Web access ›
  Your computers switches.
- **An iPhone's icon** starts with an empty storage, so it's made with a code of its own in its address: for one hour, good once, made only
  while the steps to the Home Screen show. An Android phone needs none.
- **A newer Beluga on the computer** is noticed at the next connection, and its code comes first.
- **To try it:** `node scripts/publish-start-page.mjs --out <folder>`, serve that folder at `http://localhost:<port>`, and start Beluga with
  `BELUGA_START_PAGE=http://localhost:<port>`.

### Publishing the start page

The start page is a site of plain files on GitHub Pages, in a repository of its own (`beluga-labs/beluga-labs.github.io`). Its source is `packages/start`, and `scripts/publish-start-page.mjs` builds the whole site. Nothing is edited there by hand.

- **What's in it.** The start page itself, and a copy of the web page of the newest 30 versions. `/v/<version>.json` names a version's build. `/v/<build>/files.json` lists everything that build's page can ask for: the address the page uses (`path`), where the file is (`url`), its size, SHA-256 and type, and whether it is needed to open (`start`; `companion` for Companion's page).
- **The build's name** is 16 hex digits made from the page's contents (`webBuildOf` in `src/daemon/web-build.ts`). The computer and the publisher work it out in the same way, so the computer can say which copy its phone needs.
- **Nothing changes under its address.** Files named by their contents (`/assets/`, `/companion/`) are shared by all builds. The small scripts without a hash are in the build's own folder, and the rest (the PDF reader's files, icons) is in `/files/`, also named by contents. The publisher refuses a file that is there with other contents.
- **Releasing** does it by itself ([updates.md](updates.md#releasing)). By hand:

  ```sh
  node scripts/publish-start-page.mjs --out ~/start-site            # the site in a folder, to look at
  node scripts/publish-start-page.mjs --push                        # from a release's tag: says what would change
  node scripts/publish-start-page.mjs --push --yes                  # publishes it, waits and checks it
  node scripts/publish-start-page.mjs --check https://beluga-labs.github.io/ --version 3.17.0
  ```

  `--root` names the built web page (default `packages/mac/dist`, with Companion's from `npm run build:web` in `companion/`).
- **The two pages are `.txt`.** Opened by their own address they are text, so nobody gets to Beluga's page without the worker that gives it its rules and data.
- **No other repository of the organisation may have a page**: it would be at the same address, and could read what phones keep there. The publisher looks, and refuses.
- **Taking a version back:** remove its `/v/<build>/` folder. A phone asks for the list each time a computer names a build, and doesn't open one that is gone.
- **Anyone can compare.** The same tag builds the same files: `packages/start/repo/README.md` has the steps. Who may push, and what protects the repository, is in `packages/start/repo/LOCKDOWN.md`.

### Which way, compared

| Way | Who can read the traffic | Does the address stay | Direct or relayed | As an installed app |
| --- | --- | --- | --- | --- |
| This computer, or SSH | nobody: it stays on the computer, or goes inside ssh | yes | direct | on that computer |
| Tailscale (Serve) | nobody: https ends on your computer, inside WireGuard | yes | direct, or Tailscale's relay when the networks don't allow it | yes, with Tailscale on the phone |
| Public, steady address (Funnel) | nobody in the middle: https ends on your computer. Tailscale runs the name, so it could get a certificate for it, which public certificate logs would show | yes | relayed by Tailscale | yes |
| Public link (Cloudflare), the first visit | Cloudflare | no, and it needn't: the browser goes straight from then on | relayed by Cloudflare | yes |
| The same browser after that | nobody: encrypted end to end, the meeting points and the way around too | no address at all | direct, else around through Cloudflare, sealed | yes |
| The phone app's own link | nobody: Noise, end to end | no address at all | direct first, then a relay that sees only encrypted bytes | it is the app |

### Your own domain

A quick tunnel's name changes each time. With a Cloudflare account, a named tunnel keeps one
(`cloudflared tunnel create beluga`, then `cloudflared tunnel route dns beluga beluga.example.com`
and `cloudflared tunnel run --url http://127.0.0.1:7777 beluga`); with a server that has a public
address and a domain, Caddy gets the certificate itself:

```caddyfile
beluga.example.com {
	reverse_proxy 127.0.0.1:7777
}
```

Either way, let the web port answer to that name and take a link under it:
`beluga web --allow-host beluga.example.com`, then open the link with `127.0.0.1:7777` replaced by
`beluga.example.com`. The join limits there are the local port's (Caddy's requests all come from
loopback, so they share one count): keep the proxy for yourself.

## The same Beluga as on the computer

What a window looks like is kept by each window (its theme, accent, text size, colours of rows, which lists are
grouped, that the welcome is done), so a new browser used to start from nothing, with the welcome first.

- The app sends those choices to the daemon when they change (`web.window`, `packages/mac/src/lib/window-share.ts`).
  Only the keys in `src/shared/window-seed.ts` go: never text you wrote, and not what is about one screen (the
  sidebar's width, how the panel is arranged, the microphone). They're kept in `~/.beluga/web-window.json` (0600).
- The daemon puts them in the page it serves as a JSON block (`src/daemon/web-page.ts`), and
  `packages/mac/public/web-start.js` puts them in the browser's storage before anything reads it. A choice this browser
  still has as it was given follows the computer; one you change in the browser stays.
- The welcome shows in a browser only on a computer where Beluga isn't in use yet (a new server): not when it was
  finished or skipped in the app, and not when there are projects. Finished or skipped in a browser, the daemon keeps
  that one mark too (`web.welcomed`), so the next browser isn't shown it either.

## How it opens fast

- **The state comes zipped.** The socket's first message is Beluga's whole state, megabytes for a busy one. A browser asks
  for `/ws?gz=1`, and every message over 8 KB comes as a gzipped binary one, in order (`zipSends` in
  `src/daemon/web.ts`, `packages/mac/src/lib/web-socket.ts`). Not with the socket's own compression: a tunnel or proxy
  in front may not pass that on.
- **The socket opens before the code.** `web-start.js` opens it and says hello while the code is still loading, so the
  state comes beside it; the page already knows it's served, so it asks nothing first. After a drop it asks
  `/__beluga/endpoint` again, to hear whether it's still let in.
- **A slow link is waited for.** The app gives up on a daemon after 10 seconds and starts over, which on a slow link
  began the download again each time. A browser waits 60.
- **The code is kept.** Hashed files are cached for a year, so a return visit gets the page (never stored, it has your
  choices in it) and the state. A new version of Beluga loads its changed files once.

## Coming back

A browser's link drops often: a phone in a pocket, a lift, another Wi-Fi. The page stays as it was, and goes on where it
was once its computer can be reached (`src/ipc/coming-back.ts`, `SocketClient` with `comeBack`). Only pages from the web
port do this; the app, the command line, and a computer's or a factory member's screen work as before.

- **It tries by itself:** at once, then after 0.5, 1, 2, 4, 8 and then every 10 seconds, and at once again when the
  device is online, the page is looked at again, or the phone app says its link is up (the document event
  `beluga:link-up`). After a try that failed it asks `/__beluga/endpoint`, so a browser that was signed out or locked
  goes to the door. A link that looks open but doesn't answer a ping counts as dropped; a hidden page doesn't ask.
- **It gets what it missed, not everything.** Each page has a secret id of its own (`public/web-start.js`), and says it in its
  hello with the daemon start it was attached to and the last action it has (`resume: {screen, boot, seq}`). The
  daemon keeps the last 5,000 actions or 8 MB while there is a page that can come back (`src/daemon/action-log.ts`),
  and answers `resumed` with the ones after it. When they aren't all there, are longer than a whole state, or the daemon
  was restarted, a `welcome` brings the whole state, and the page still stays. In the demo that is 0.3 KB instead of 53 KB.
- **Nothing runs twice.** What was asked when the link dropped is asked again under the same number. The daemon keeps each
  page's answers until the page says it has them (`done` on its next call), or 10 minutes after it left
  (`src/daemon/screen-calls.ts`). They count only together with the browser session: another browser that names the
  page gets nothing. After a restart nobody can know whether the last call ran, so it isn't sent again, and the page says so.
- **What you do meanwhile.** A message waits as long as it takes and goes once. It's also kept in this browser's storage: if the
  page goes first, the next one shows it and leaves it to you, as it may have arrived (`lib/outbox.ts`). Something
  you pressed (Merge, Archive) waits 3 minutes at most. What the page asks by itself is refused at once.
- **Terminals** start over from the program's last output, so nothing shows twice. What you type into one while the link
  is down isn't kept.
- **The mark.** After 1.5 seconds a small mark under the header says "Offline · as of 2:02 PM", and what waits to go
  (`layout/LinkMark.tsx`). When Beluga was updated meanwhile, the page loads the new version by itself, unless
  you're writing: then the mark offers Reload.

## On a phone

Below 700 px the window is one column (`layout/PhoneFrame.tsx`, `styles/phone.css`): the sidebar is a drawer that follows
your finger, the panel a sheet, dialogs come up from the bottom, and a terminal has a row with the keys a phone's
keyboard lacks (Esc, Tab, Ctrl, arrows). The phone's own Back closes what's open, then goes to the page before, and
leaves Beluga only when there's nothing left to go back to (`lib/phone-back.ts`).

## Companion in a browser

The phone app's own screens run in a browser too, at `/companion/` on the same port, for the same browsers (BLG-2004).
Same sign-in, same address: nothing to pair.

- **Changing between the two.** A phone's browser opens Full Beluga. The phone button at the top of its sidebar opens
  Companion; Companion's Settings has Open Full Beluga, and Start in Full Beluga to turn off for who would rather start in
  Companion. That choice is this browser's (`beluga.start`); `public/web-start.js` reads it before anything else loads. A
  tab that went to Full Beluga on purpose stays there.
- **The link** is a WebSocket at `/companion-link`, behind the same checks as `/ws` (the page's own origin, an open
  session; revoking or locking closes it with 4401). Behind it the browser is a phone to the companion host for as long as
  it's open (`src/companion/browser-phone.ts`, `CompanionHost.acceptBrowser`): the same frames, views and calls, and the
  phone's limits (`src/companion/coverage.ts`). It's never listed among the paired phones. Long
  frames come gzipped, as on `/ws`.
- **Videos, sounds and saving** come from `/companion/media/<ref>/<name>` (`src/daemon/web-companion.ts`), through the
  same gate as over the link (`src/companion/files.ts`). Only sounds and videos are shown; anything else comes as a
  download, never as a page of Beluga's origin.
- **In the app only**: the computer using the phone (Beluga Link, Wireless debugging), widgets, your other computers'
  own links, the fingerprint, and the direct link. Settings › Only in the app says so, with where to get it.
- **The build**: `node packages/companion/scripts/build-web.mjs <web root>/companion` (Expo's web export, tree-shaken,
  without the demo). `build-sidecar.mjs` and `build-server.mjs` run it, so the app and the server ship it. In a checkout:
  `npm run build --prefix packages/mac`, then the same with `packages/mac/dist/companion`. Without it `/companion/` isn't
  there and the button doesn't show. Its terminal's code is two files beside the page (`terminal.js`, `terminal.css`),
  as the page's policy runs nothing written in it.

## The app's native bits in a browser

A page served by the web port knows it (`webServed()` in `lib/boot.ts`); one from the development
server (vite, the e2e demo) is a plain browser and keeps its development behaviour. Every
`inApp()` branch, and what a served page does instead:

| Where (`packages/mac/src/…`) | In the app | In a served browser |
| --- | --- | --- |
| `main.tsx`, `popup/main.tsx`: `data-app="tauri"` | the window's own look (vibrancy, title bar) | a plain page (`data-web="true"`) |
| `lib/boot.ts` `endpoint()` | asks Tauri for the daemon's port and token | `/__beluga/endpoint` says `{ web: true }`; the socket is this origin's `/ws`, its session cookie lets it in |
| `lib/boot.ts` `copyText` cap, `lib/copy.ts` | the app's clipboard | `navigator.clipboard` (needs https or localhost) |
| `lib/boot.ts` `notify` cap | macOS banners with actions, the pop-up for requests | Web Push, turned on in Settings (see Notifications with the page closed); before that, a browser that allowed them shows them while the page is open; clicking one goes to its chat or request; a friend's message is the in-window banner as in the app |
| `lib/boot.ts` `openExternal`, `lib/system.ts` | the default browser | a new tab |
| `lib/boot.ts` `raise` | brings the window forward | `window.focus()` |
| `lib/projects.ts` `pickFolders` (Add Project › Choose Folders…, New Project › Change…, Share a Folder, `FormSheet` folders, Settings › People & access › Add Folder…) | the Open panel | Beluga's own folder picker over the server's folders (`dialogs/FolderBrowser.tsx`, `local.browse`) |
| `lib/projects.ts` `pickImage` (a project's Change Icon…) | the Open panel | the browser's file picker; the image is uploaded and used from there |
| `dialogs/AddProjectSheet.tsx` folder drop | folders dropped on the window are added | not offered (your computer's folders aren't the server's): "Choose a project folder where Beluga runs" with Choose Folders… |
| `chat/use-attachments.tsx` Finder drop | files dropped on a conversation attach by their path | files dropped on the message box are uploaded (`/upload`, into `~/.beluga/uploads`) and attach by their path there; images attach as pictures as before |
| `chat/paste-paths.ts` Paste as Plain Text | the app's clipboard | `navigator.clipboard.readText()` |
| `network/NetComposer.tsx` paper clip | the Open panel | the browser's file picker, sent as data |
| `network/ConversationView.tsx` drop | the app's drop event | the browser's drop event, sent as data |
| `network/ChatFiles.tsx` Open, Show in Finder, Save As… | open, reveal, the Save panel | Download (a one-time `/download/<token>` link, `web.download`) |
| `lib/files.ts` `revealInFinder`, `openWithDefaultApp`, `saveFile` | Finder, the default app, the Save panel | a file is downloaded; a folder's path is copied and said |
| `lib/save-text.ts` Save As… (tables) | the Save panel | a browser download |
| `tasks/TaskSections.tsx` Add Files | the Open panel | the browser's file picker, uploaded |
| `tasks/use-task-drop.tsx` | Finder drops on a task, its card or row | the browser's drop on the same places, uploaded |
| `layout/Sidebar.tsx` folder drop | folders dropped on the sidebar become projects | not offered (as Add Project) |
| `network/AddFriendSheet.tsx` paste a code | the app's clipboard | `navigator.clipboard.readText()` |
| `network/net-native.ts` idle, your status | the Mac's idle time; the menu bar | the page's own input; nothing |
| `lib/native.ts` tray, Dock badge, deep links, window focus, notification taps | the menu bar icon, the Dock, `beluga://` links | hidden: the page's title and in-window banners only |
| `lib/updates.ts`, `dialogs/UpdateSettings.tsx` | checks, downloads and installs updates | hidden: the server's Beluga updates, not the page |
| `dialogs/Settings.tsx` Menu Bar pane, Reduce transparency | the menu bar icon, vibrancy | hidden |
| `dialogs/VoiceSettings.tsx` From any app, `lib/dictation.ts` global shortcut | a shortcut that works in any app | hidden: the shortcut works while the page has focus |
| `layout/AppMenu.tsx`, `lib/app-menu-model.ts` the menu bar | the menu bar: Settings… (⌘,) and the rest | a gear button at the sidebar's top left (in the toolbar while the sidebar is hidden): Settings…, Keys and Commands, Find or Do Anything…, then File, View and Go, run as the menu bar's items are. Left out: what does nothing in a browser (updates, Window, Quit, Open the Log) and the Conversation and Workspace menus, which the toolbar shows |
| `lib/shortcuts.ts` menu keys | the app's menu shows your shortcuts | nothing to send (the page has no menu bar) |
| `lib/sounds/*` | macOS sounds, installed for banners | Beluga's own sounds in the page; macOS system sounds are left out |
| `lib/sounds/access.ts`, `lib/privacy.ts` | asks macOS about notifications, the screen, the microphone | the browser's permissions |
| `lib/window-active.ts` | the window's focus | the page's visibility and focus |
| `gateway/popup-bridge.ts`, `gateway/request-native.ts` | the floating request pop-up, notification buttons | requests in the window (NeedsYou and the Requests view) |
| `gateway/AccessSettings.tsx` Add Folder… | the Open panel | Beluga's folder picker |
| `layout/ProjectTree.tsx` Change Icon… | the Open panel | the browser's file picker, uploaded |
| `lib/native-routes.ts` Share a Folder… | the Open panel, then who | the Share a Folder sheet with Choose… (Beluga's folder picker) |

Uploads (`src/daemon/web-files.ts`) go to `~/.beluga/uploads/<day>/<random>/<name>` (0600 files in
0700 folders), up to 512 MB each, only from the page's own origin and a browser that's let in.
Downloads are one-time links, good for a minute; a friend's shared file is fetched to the server
first and deleted once it's sent.

## The same bits on one of your computers' pages

A page of one of your computers (BLG-784) draws in your own app, so the app's native bits work, but
what they name is on this Mac while the work runs there. The same list applies, done this way
(BLG-793):

- A pasted or dropped picture goes as bytes (`attachments.add` runs on the computer), as in a browser.
- Files dropped from Finder on the message box go there a piece at a time (`machines.upload.send`:
  this Mac's daemon reads each piece and puts it there with `machines.upload.put`, into
  `~/.beluga/uploads` there), with their progress in the box, then wait by their path there.
- Folder pickers on its page (`pickFolders` with the page's computer: a form's folder, Import a
  Conversation) walk that computer's folders with Beluga's own picker (`local.browse` there).
