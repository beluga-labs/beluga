import os from 'node:os';
import { expect, it } from 'vitest';
import { FolderInUseByRun, FolderUse, askedByRun, outsideRun } from '../src/workspaces/folder-use.js';

/** A free run in a main folder and Beluga's own changes there never overlap (workspaces/folder-use.ts). */
it('a run is in the way while it works: not for its own tool, but for what that sets going; a terminal only during a turn', async () => {
  const use = new FolderUse();
  const dir = os.tmpdir();
  const leave = await use.enter(dir, 'ws:a', 'A');
  expect(use.busy(dir)).toBeDefined();
  expect(askedByRun('ws:a', () => use.busy(dir))).toBeUndefined();
  expect(askedByRun('ws:a', () => outsideRun(() => use.busy(dir)))).toBeDefined();
  leave();
  let working = false;
  await use.enter(dir, 'ws:t', 'Terminal', () => true, () => working);
  expect(use.busy(dir)).toBeUndefined();
  working = true;
  await expect(use.change(dir, async () => undefined)).rejects.toThrow();
  // A change that goes on ends before a run begins.
  working = false;
  let done = false;
  const change = use.change(dir, () => new Promise<void>((r) => setTimeout(() => ((done = true), r()), 20)));
  await use.enter(dir, 'ws:b', 'B');
  expect(done).toBe(true);
  await change;
});

it('one change of a folder at a time, in the order they came; a run that comes while one waits goes first', async () => {
  const use = new FolderUse();
  const dir = os.tmpdir();
  const said: string[] = [];
  const job = (name: string) => async () => {
    said.push(`${name} starts`);
    await new Promise<void>((r) => setTimeout(r, 10));
    said.push(`${name} ends`);
    if (name === 'a') throw new Error('refused');
  };
  const [a, b] = await Promise.allSettled([use.change(dir, job('a')), use.change(dir, job('b'))]);
  expect([a!.status, b!.status, ...said]).toEqual(['rejected', 'fulfilled', 'a starts', 'a ends', 'b starts', 'b ends']);
  const first = use.change(dir, job('c'));
  const second = use.change(dir, job('d'));
  const run = use.enter(dir, 'ws:r', 'R');
  await expect(second).rejects.toThrow(FolderInUseByRun);
  await Promise.all([first, run]);
  expect(said).not.toContain('d starts');
});
