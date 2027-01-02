import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileServer, RefTable } from '../src/companion/files.js';
import { outputFolders } from '../src/companion/output-cache.js';
import { ConvView } from '../src/companion/protocol.js';
import { type ConvOutput, type ViewContext, viewOf } from '../src/companion/views.js';
import { botChannel } from '../src/core/sentinel/bot.js';
import type { BotMark, Sentinel } from '../src/core/sentinel/model.js';
import { type DomainState, initialState } from '../src/core/store.js';

/**
 * Pictures and videos an agent showed reach the phone as refs it can fetch: by their path here, or
 * by the copy Beluga made for the people who read the answer (core/answer-images.ts), also in a chat
 * that works in worktrees (work_in_project).
 */

const ME = 'me0000000000000000000000000000me';
const T0 = 1_760_000_000_000;
const CHAT = path.resolve('/home-of/chats/c1');
const TREE = path.resolve('/home-of/workspaces/app/w1');
const clip = path.join(TREE, '.beluga', 'scratch', 'clip.mp4');
const notes = path.join(TREE, '.beluga', 'scratch', 'notes.md');

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ws = (id: string, kind: string, at: string, more: object = {}) => ({ id, projectId: 'p1', projectRoot: '/app', name: id, path: at, kind, createdAt: T0, external: false, ...more });

/** A chat that moved into a worktree and showed `text` there. */
const stateWith = (text: string, workspaces: object[] = [ws('c1', 'chat', CHAT, { worktrees: ['w1'] }), ws('w1', 'worktree', TREE, { chat: 'c1' })]): DomainState =>
  ({
    ...initialState('r'),
    selfId: ME,
    projects: [{ id: 'p1', name: 'app', root: '/app', addedAt: T0, workspaces }],
    log: [{ type: 'agent', id: 'a1', requestId: 'r1', channel: 'ws:c1', owner: ME, ownerName: 'k', requesterName: 'k', status: 'done', text, steps: [], subagents: [], ts: T0, endTs: T0 + 5 }],
  }) as unknown as DomainState;

const outputs: ConvOutput[] = [
  { path: clip, size: 900, ts: T0 + 1, cwd: TREE },
  { path: notes, size: 20, ts: T0 + 2, cwd: TREE },
];

function shown(text: string, refs = new RefTable(), state = stateWith(text), files = outputs) {
  const ctx: ViewContext = { refs, mac: { name: 'm', version: '1' }, outputs: () => files };
  const view = ConvView.parse(viewOf(state, ctx, 'conv:ws:c1'));
  return { view, prose: view.turns[0]!.prose, refs };
}

describe('what an agent shows, on the phone', () => {
  it('a picture by its path is a ref, one in code is not, and one that may not go says so', () => {
    const { prose, refs } = shown(`![Home](${path.join(TREE, 'home.png')}) \`![x](/a.png)\` ![Key](${path.join(TREE, '.ssh', 'k.png')}) ![Web](https://e.com/a.png)`);
    const ref = /!\[Home\]\((out:[\w-]+)\)/.exec(prose.text)?.[1];
    expect(refs.resolve(ref!)?.path).toBe(path.join(TREE, 'home.png'));
    expect(prose.text).toContain('`![x](/a.png)`');
    expect(prose.text).toContain('![Web](https://e.com/a.png)');
    expect(prose.text).not.toMatch(/!\[Key\]|\.ssh/);
    expect(prose.text).toMatch(/Key \(.+\)/);
  });

  it('the copy made for a chat’s other readers opens too; never another file by that link', async () => {
    const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'phone-pictures-')));
    dirs.push(home);
    vi.stubEnv('BELUGA_HOME', home);
    const room = path.join(home, 'attachments', 'room');
    mkdirSync(room, { recursive: true });
    writeFileSync(path.join(home, 'identity.png'), 'private');
    writeFileSync(path.join(room, 'answer-0123456789ab-clip.gif'), 'GIF89a');
    symlinkSync(path.join(home, 'identity.png'), path.join(room, 'answer-0123456789ab-out.png'));
    const link = (file: string, owner = ME) => `![Clip](klaud-attachment:${owner}/${file})`;

    const { prose, refs } = shown(link('answer-0123456789ab-clip.gif'));
    const ref = /^!\[Clip\]\((out:[\w-]+)\)$/.exec(prose.text)?.[1];
    expect(prose.files?.[ref!]).toMatchObject({ kind: 'image', name: 'clip.gif' });
    const server = new FileServer({ refs, thumbsDir: path.join(home, 'thumbs') });
    expect(Buffer.from((await server.piece(ref!, 'full', 0)).b64, 'base64').toString()).toBe('GIF89a');

    const out = /\((out:[\w-]+)\)/.exec(shown(link('answer-0123456789ab-out.png'), refs).prose.text)![1]!;
    await expect(server.piece(out, 'full', 0)).rejects.toThrow();
    for (const bad of [link('..%2Fidentity.png'), link('identity.json'), link('answer-0123456789ab-clip.gif', 'b'.repeat(32))]) expect(shown(bad).prose.text).not.toMatch(/out:|klaud/);
  });

  it('a video goes as a link an older phone reads as words, with what a newer one needs to play it', () => {
    const { prose } = shown(`![Football](${clip})`);
    const ref = /^\[Football\]\((out:[\w-]+)\)$/.exec(prose.text)?.[1];
    expect(prose.files?.[ref!]).toMatchObject({ ref, kind: 'video', name: 'clip.mp4', size: 900 });
  });

  it('a sound goes as a video does, with its own type', async () => {
    const at = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'phone-sound-'))), 'my rain.ogg');
    dirs.push(path.dirname(at));
    writeFileSync(at, 'OggS');
    const { prose, refs } = shown(`![Rain](<${at}>)`);
    const ref = /^\[Rain\]\((out:[\w-]+)\)$/.exec(prose.text)?.[1];
    expect(prose.files?.[ref!]).toMatchObject({ kind: 'video', name: 'my rain.ogg' });
    expect(await new FileServer({ refs, thumbsDir: os.tmpdir() }).piece(ref!, 'full', 0)).toMatchObject({ mime: 'audio/ogg', size: 4 });
  });

  it('a path in code opens the output it names, by its full path or from its folder; other code stays code', () => {
    const { prose } = shown(`\`.beluga/scratch/clip.mp4\` and \`${notes}\`, not \`src/app.ts\` or \`clip.mp4\``);
    expect(Object.keys(prose.files ?? {}).sort()).toEqual(['.beluga/scratch/clip.mp4', notes].sort());
    expect(prose.files?.[notes]).toMatchObject({ kind: 'markdown' });
  });

  it('a file your agent gave you opens from its name alone and from a link to it', () => {
    const exe = path.join(TREE, 'builds', 'Game.exe');
    const { view, prose } = shown(`\`Game.exe\` or [the game](<${exe}>), not [this](src/app.ts)`, undefined, undefined, [{ path: exe, size: 9, ts: T0 + 3, handed: 'file' }]);
    const ref = /\[the game\]\((out:[\w-]+)\)/.exec(prose.text)?.[1];
    expect(view.turns[0]!.outputs).toMatchObject([{ ref, name: 'Game.exe', kind: 'file', handed: true }]);
    expect(prose.files).toMatchObject({ 'Game.exe': { ref }, [ref!]: { ref } });
    expect(prose.text).toContain('[this](src/app.ts)');
  });

  it('a file that is gone says so, not its path', async () => {
    const { prose, refs } = shown(`![Home](${path.join(TREE, 'gone.png')})`);
    const ref = /\((out:[\w-]+)\)/.exec(prose.text)![1]!;
    const why = await new FileServer({ refs, thumbsDir: os.tmpdir() }).piece(ref, 'full', 0).catch((e: Error) => e.message);
    expect(why).toMatch(/no longer/);
    expect(why).not.toContain('gone.png');
  });
});

describe('what a whale made, under its message on the phone', () => {
  const whale = { id: 's1', name: 'Sounds', icon: 'bell', projectId: 'p1', trigger: { kind: 'manual' }, steps: [], access: 'look', limits: { minutes: 30, pauseAfter: 3 }, notify: 'both', paused: false, createdAt: T0, updatedAt: T0 } as unknown as Sentinel;
  const said = (id: string, bot: BotMark) => ({ type: 'chat', id, channel: botChannel('s1'), from: ME, name: 'k', byAgent: true, text: 'Here you go.', ts: T0, bot });
  const base = initialState('r');
  const state = {
    ...base,
    selfId: ME,
    sentinel: { ...base.sentinel, items: [whale], runs: [{ id: 'r1', sentinelId: 's1', made: [{ name: 'day/Report.pdf', size: 9 }] }] },
    log: [said('m1', { kind: 'note', made: [{ name: 'New sounds/0 All in order.ogg', size: 7 }, { name: 'make.xyz', size: 1 }] }), said('m2', { kind: 'run', runId: 'r1' })],
  } as unknown as DomainState;
  const view = (refs: RefTable, member?: string) => ConvView.parse(viewOf(state, { refs, mac: { name: 'm', version: '1' }, ...(member ? { member } : {}) }, `conv:${botChannel('s1')}`));

  it('goes as refs the phone fetches, its own and those of the run it reports; never a kind that may be source', () => {
    const refs = new RefTable();
    const [own, run] = view(refs).turns.map((t) => t.made);
    expect(own).toMatchObject([{ name: 'New sounds/0 All in order.ogg', label: '0 All in order.ogg', mime: 'audio/ogg', size: 7 }]);
    expect(run).toMatchObject([{ name: 'day/Report.pdf', label: 'Report.pdf' }]);
    expect(refs.resolve(own![0]!.ref)?.doc).toEqual({ file: 'New sounds/0 All in order.ogg', sentinelId: 's1' });
  });

  it('only its owner reads them: a factory member’s phone gets none', () => {
    expect(view(new RefTable(), 'm'.repeat(32)).turns.some((t) => t.made)).toBe(false);
  });
});

describe('the folders of a chat', () => {
  it('are its worktrees and its own, for outputs and Files; never one that is another chat’s, or archived', () => {
    const state = stateWith('hi', [
      ws('c1', 'chat', CHAT, { worktrees: ['w1', 'w2', 'w3'] }),
      ws('w1', 'worktree', TREE, { chat: 'c1' }),
      ws('w2', 'worktree', '/other', { chat: 'c2' }),
      ws('w3', 'worktree', '/old', { chat: 'c1', archived: true }),
    ]);
    expect(outputFolders(state.projects, state.projects[0]!.workspaces[0]!).map((f) => f.path)).toEqual([TREE, CHAT]);
    expect(shown('hi', new RefTable(), state).view.folders?.map((f) => f.topic)).toEqual(['conv:ws:w1', 'conv:ws:c1']);
  });
});
