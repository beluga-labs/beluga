---
name: verify
description: >-
  Start the Beluga app in isolation and do a smoke test of the changed behavior from end to end.
  Use this skill in the end checks of each implementation. Use it also to make the visual proof
  of a pull request.
---

# Verify Beluga

The run starts the app's page (`packages/mac`) in Chromium and a real daemon (`src/`) in demo mode.
The demo simulates the friends and the agents. Git, the terminal and the store are real.

The run uses the end-to-end setup of the repository: `scripts/e2e-lock.mjs` and `packages/mac/e2e/`.
It has its own port, its own data folder and its own home folder. It does not use the installed
Beluga app, `~/.beluga` data, real accounts or tokens. Only the lock file is in `~/.beluga/e2e`.

## 1. Prepare

- Install the dependencies if they are missing: `npm ci && npm ci --prefix packages/mac`.
- Install the browser if it is missing: `npx --prefix packages/mac playwright install chromium`.
- `ffmpeg` makes the GIF. Without it, the run saves only the pictures.
- Use macOS. Linux is not tested, and a stopped run can leave processes there.

## 2. Find the flow

List the files that changed since `main` of `beluga-labs/beluga`:

```bash
remote=$(git remote -v | awk '/beluga-labs\/beluga(\.git)? \(fetch\)/ { print $1; exit }')
git fetch "$remote" main
git diff --name-only "$remote/main...HEAD"
```

In a clone of a fork, `origin` is the fork, and its `main` can be old. Then find the row.

| Changed area | Flow | Expected result |
|---|---|---|
| The page, `packages/mac/src/` | The smoke test and a spec for the changed screen | The screen shows the changed behavior |
| The daemon, `src/` | The smoke test and a spec that uses the changed behavior through the page | The page shows the result from the daemon |
| The page that `beluga web` serves, `src/daemon/web*.ts` | The smoke test, then `npm run e2e -- --project=web` in `packages/mac` | `PASS`, and the same result of the project as on `main` |
| Work on a different computer, `src/machines/` | The smoke test, then `npm run e2e -- --project=remote` in `packages/mac` | `PASS`, and the same result of the project as on `main` |
| Other files | The smoke test | `PASS` |

To get a spec for the changed behavior, use the first possible option:

1. Use the spec in `packages/mac/e2e/` that covers the behavior.
2. Write a temporary spec in `.beluga/scratch/<name>.spec.ts`. Git ignores this folder.
   Use `smoke.spec.ts` in this folder as the example. Import `test` and `expect` from
   `../../packages/mac/e2e/fixtures.js`. Save each picture to `process.env.SHOTS`.

Wait for a condition in each step. Do not add a sleep or a retry.

## 3. Run

Run this command from the repository root:

```bash
node scripts/e2e-lock.mjs node .claude/skills/verify/verify.mjs [spec...]
```

- Without a spec, the command runs only the smoke test. With specs, it runs the smoke test and them.
- Only one end-to-end run can use the computer at a time. The command waits for the other run and
  prints its name. Do not stop the other run. Do not delete the lock.
- The wait can be long. Run the command in the background with a timeout of more than 60 minutes.
- After 60 minutes of wait, the command stops with exit code 1 and without a `PASS` or `FAIL` line.
  Then the smoke test did not run. Report "not run", not `FAIL`.
- If the computer sleeps during the run, the result is not valid. A closed laptop on battery sleeps.
  If a run fails and its time is much longer than usual, compare its start time with the last sleep and wake times: `sysctl kern.sleeptime kern.waketime`.
  If the computer slept, report the sleep and do the run again when the computer stays awake.
- If a spec needs a demo scene, set `BELUGA_DEMO_SCENE` in front of the command.
- To stop the run, send `SIGTERM` to the `e2e-lock.mjs` process of this worktree. Do not send it to
  the shell that started the process. Do not use `SIGKILL`.
  - If the run started, use `pid` from `~/.beluga/e2e/lock.json`. First make sure that `worktree` in
    this file is this worktree.
  - If the run waits, use `pgrep -fl 'e2e-lock.mjs node .claude/skills/verify'`. First make sure that
    the working folder of the process is this worktree: `lsof -a -p <pid> -d cwd`.

The smoke test does these steps:

1. The room loads from the daemon.
2. The agent answers a message in a worktree.
3. The conversation is still there after a reload.
4. The Changes tab shows a diff from git.
5. The terminal runs a command.
6. A setting changes the app.

## 4. Proof

The run replaces the folder `.beluga/scratch/verify/`:

- `verify.gif`: all the pictures in sequence.
- `*.png`: one picture for each step.
- `failures/`: the picture and the error of each failed test, and the log of each daemon.

Look at each picture before you attach it to a pull request. Do not commit the proof.

## 5. Stop and report

The run stops its processes and deletes its temporary folders, also after a failure.

Report these items:

- `PASS` or `FAIL`, from the last lines of the output. Exit code 0 is `PASS`. A spec with only skipped
  tests gives `FAIL`.
- Each step and its result.
- The path of the proof.

If the run fails, do not run it again to get a `PASS`. Find the cause first.

Some specs in `packages/mac/e2e/` also fail on `main`. If a spec of that folder fails, run the same
command in a worktree of `main`. Compare the errors, not only the names of the tests.

## Limits

This run does not test these parts. Tell the user when the change touches one of them.

- The native shell (`packages/mac/src-tauri/`), the installer and the updater.
- The phone app (`packages/companion/`).
- Real agents (Claude Code, Codex and others), their sign-in, GitHub and the real network.
- The `beluga` commands. Do not run them as a test: some of them change or start the installed Beluga,
  also when `BELUGA_HOME` is set.
