import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { canClone } from '../src/workspaces/clone-tree.js';

// macOS numbers file systems as they load: APFS is not 0x1a on every Mac.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, statfsSync: (p: string) => ({ ...fs.statfsSync(p), type: 0x1f }) };
});

it.runIf(process.platform === 'darwin')('a Mac whose APFS has another type number still clones, and the probe leaves nothing behind', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-clone-tree-'));
  try {
    expect(await canClone(dir, dir)).toEqual({ ok: true });
    expect(readdirSync(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
