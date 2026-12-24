import os from 'node:os';
import { expect, it } from 'vitest';
import { FolderUse, askedByRun, outsideRun } from '../src/workspaces/folder-use.js';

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
