import { appendFileSync, mkdirSync, mkdtempSync, renameSync, truncateSync, writeFileSync } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { encodeProjectDir } from '../src/agent/runtime/claude/claude-sessions.js';
import { ServerInstructions, Transcripts } from '../src/agent/runtime/claude/server-instructions.js';

/** With the MCP tool list cache on, a chat that lacks a server's instructions connects to it, and no other turn does. */

const delta = (addedNames: string[], removedNames: string[] = [], isSidechain = false) => ({ type: 'attachment', isSidechain, attachment: { type: 'mcp_instructions_delta', addedNames, removedNames } });
const compacted = { type: 'system', subtype: 'compact_boundary', isSidechain: false };

it('reads what the model was told from the transcript: given, taken back, compacted', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'told-'));
  const cwd = path.join(home, 'w');
  const dir = path.join(home, 'projects', encodeProjectDir(cwd));
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 's.jsonl');
  const text = (...lines: unknown[]): string => lines.map((l) => `${JSON.stringify(l)}\n`).join('');
  // Small blocks, so lines and marks lie across them.
  const transcripts = new Transcripts(64);
  const now = async (): Promise<string[]> => {
    const told = await transcripts.toldIn(home, cwd, 's');
    // What was remembered, and where the blocks end, change nothing.
    for (const bytes of [57, 90, 1 << 20]) expect(await new Transcripts(bytes).toldIn(home, cwd, 's')).toEqual(told);
    return [...told!.has];
  };
  const has = (...lines: unknown[]): Promise<string[]> => {
    writeFileSync(file, `${text(...lines)}{"type":"attachm`);
    return now();
  };
  expect(await has(delta(['docs', 'wiki']), delta([], ['wiki']))).toEqual(['docs']);
  expect(await has(delta(['docs']), compacted, delta(['wiki']))).toEqual(['wiki']);
  // A sub-agent's own, and words that only quote one.
  expect(await has(delta(['docs'], [], true), { type: 'user', message: { content: JSON.stringify(delta(['wiki'])) } })).toEqual([]);
  // It grows between two reads, also in the middle of a line; then it is cut, and another one takes its place.
  writeFileSync(file, text(delta(['docs']), { picture: 'x'.repeat(500) }));
  expect(await now()).toEqual(['docs']);
  const more = text(delta(['wiki']));
  appendFileSync(file, more.slice(0, 60));
  expect(await now()).toEqual(['docs']);
  appendFileSync(file, more.slice(60, -1));
  expect(await now()).toEqual(['docs', 'wiki']);
  appendFileSync(file, `\n${text(delta([], ['docs']))}`);
  expect(await now()).toEqual(['wiki']);
  writeFileSync(file, text(delta(['mail'])));
  expect(await now()).toEqual(['mail']);
  writeFileSync(`${file}.new`, text(delta(['maps']), { picture: 'y'.repeat(900) }));
  renameSync(`${file}.new`, file);
  expect(await now()).toEqual(['maps']);
  expect(await transcripts.toldIn(home, cwd, 'gone')).toBeUndefined();
  // Claude Code cuts it while it is read: that read says nothing, and ends.
  writeFileSync(file, text({ picture: 'z'.repeat(900) }, delta(['docs'])));
  const handle = await open(file, 'r');
  const reads = vi.spyOn(Object.getPrototypeOf(handle) as FileHandle, 'read');
  await handle.close();
  reads.mockImplementationOnce(async (...args: unknown[]) => {
    reads.mockRestore();
    truncateSync(file, 100);
    const again = await open(file, 'r');
    return (again.read as (...a: unknown[]) => Promise<never>)(...args).finally(() => again.close());
  });
  expect(await new Transcripts(64).toldIn(home, cwd, 's')).toBeUndefined();
});

it('connects for a server whose instructions the chat lacks, unless it gives none or never answers', () => {
  const servers = { docs: { type: 'http' as const, url: 'https://docs' }, wiki: { type: 'http' as const, url: 'https://wiki' } };
  const told = (has: string[], ever = has) => ({ has: new Set(has), ever: new Set(ever) });
  const all = new ServerInstructions();
  expect(all.mustConnect(undefined, undefined, servers)).toBe(true);
  expect(all.mustConnect('a', undefined, servers)).toBe(true);
  expect(all.mustConnect('a', told(['docs', 'wiki']), servers)).toBe(false);
  expect(all.mustConnect('a', told(['docs'], ['docs', 'wiki']), servers)).toBe(true);
  // The wiki is down: the others stay cached, until a chat reaches it.
  all.started(servers, true, [{ name: 'docs', status: 'connected' }, { name: 'wiki', status: 'failed' }]);
  expect(all.mustConnect('a', told(['docs']), servers)).toBe(false);
  all.started(servers, true, [{ name: 'docs', status: 'connected' }, { name: 'wiki', status: 'connected' }]);
  expect(all.mustConnect('a', told(['docs']), servers)).toBe(true);
  // It answered, and the transcript never names it: it has none to give, to any chat.
  all.modelAnswered('b', servers, [{ name: 'docs', status: 'connected' }, { name: 'wiki', status: 'connected' }]);
  expect(all.mustConnect('b', told(['docs']), servers)).toBe(false);
  expect(all.mustConnect('a', told(['docs']), servers)).toBe(false);
});
