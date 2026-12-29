# A Linux user for each member (design, not built)

Everything on a factory runs as one Linux user today. Beluga keeps members apart in its own app, but a
member who runs commands there can read another's files. A Linux user for each member closes that. This
note says what is ready for it, and the steps.

## What is ready

`src/factory/member-home.ts` is the one place that knows where a member's things are and how a process
starts as them:

| It answers | Today | With a Linux user |
|---|---|---|
| `dir`, `tools`, `secrets`, `chrome` | a 0700 folder under `~/.beluga/factory/members/` | the same, in the member's own home |
| `subscription()` | Beluga's folder for that sign-in | a folder in the member's home |
| `launchAs()` | the environment as it is | also the user to start as |

The tokens of web tools don't move: the daemon keeps them and a run only gets an address
(`src/capabilities/adapters/relay.ts`). A run of another user can't read them from then on.

## Steps

1. **Make the users.** Set Up makes one for each member (`beluga-<digest>`), with no password and no login
   shell for others. A small root helper starts processes as them, and does nothing else.
2. **Move the homes.** `dirOf` answers the new place. Move each folder once, then change its owner. Keep the
   old one until the new one was read.
3. **Move the sign-ins.** The callers of `subscriptionHomeDir` for a member ask `subscription()` instead.
   What is linked from the factory's own Claude folder is copied or mounted read-only.
4. **Start runs as them.** Agent runs, terminals, scripts of whales, setup commands and sign-in commands go
   through `launchAs()`. Today only the check of a program tool does.
5. **Worktrees.** A member's worktree belongs to their user. The project's main checkout is shared
   read-only. A chat with several people runs as the member whose turn it is, so its files need a group.
6. **Each Chrome as its user.** Each member has a Chrome, a screen and a socket folder of their own already
   (`src/factory/chrome/`). `startOn` and `startXvnc` in `real.ts` start them through `launchAs()`, and the
   helper no longer needs a `USER` of its own.
7. **Say it.** Take the notes about one login out of the app, `factory.md` and `security.md`.

## Open questions

- Docker: a member in the `docker` group is as good as root.
- A factory on macOS or Windows: neither has this yet, so they keep one login.
- Disk: each user has their own package caches.
