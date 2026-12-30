import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type WhaleMsg, parseShareFrame } from '../../src/core/friend-share/protocol.js';
import type { WhaleShares } from '../../src/core/friend-share/whale-model.js';
import { Whales } from '../../src/core/friend-share/whales.js';
import { Carry } from '../../src/core/sentinel/carry.js';
import { swapped } from '../../src/core/sentinel/carry-model.js';
import { botChannel } from '../../src/core/sentinel/bot.js';
import type { SentinelDraft, Step } from '../../src/core/sentinel/model.js';
import type { TrustLevel } from '../../src/core/trust.js';
import { setup } from '../sentinel-fakes.js';

/** The files a shared whale needs go with it (src/core/sentinel/carry.ts, src/core/friend-share/whale-inbox.ts). */

const ends: Array<() => void> = [];
afterEach(() => ends.splice(0).reverse().forEach((end) => end()));

const tmp = (): string => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-carry-')));
  ends.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const file = (home: string, name: string, text: string | Uint8Array, at?: number): string => {
  const f = path.join(home, ...name.split('/'));
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, text);
  if (at) utimesSync(f, at / 1000, at / 1000);
  return f;
};
const step = (command: string): Step => ({ kind: 'script', id: 's1', name: 'Run', command, cwd: 'home', timeoutSec: 60 });
const look = (home: string, command: string, more: Partial<ConstructorParameters<typeof Carry>[0]> = {}): Carry => new Carry({ steps: [step(command)], home, runs: [], keyed: () => false, ...more });

describe('what goes along', () => {
  it('the scripts, what they import and name, and one from elsewhere; not a neighbour, a secret or what a run wrote', () => {
    const home = tmp();
    const run = { startedAt: 1_760_000_000_000, endedAt: 1_760_000_060_000, state: 'done' };
    file(home, 'jobs/week/collect.py', 'import helper\nfrom lib.dates import week\nopen("data.json")\nopen("credentials.json")\nlogo = "~/Pictures/brand/logo.svg"\nos.environ["TEAM_ID"]\nsubprocess.run(["gh", "pr"])\n');
    file(home, 'jobs/week/helper.py', 'T = "templates"\n');
    file(home, 'jobs/week/lib/dates.py', '');
    file(home, 'jobs/week/templates/page.html', '<p>');
    file(home, 'jobs/week/data.json', '{}', run.startedAt + 5_000);
    file(home, 'jobs/week/credentials.json', '{}');
    file(home, 'jobs/week/diary.txt', 'private');
    file(home, 'Pictures/brand/logo.svg', '<svg/>');
    file(home, 'Pictures/brand/other.svg', '<svg/>');
    const c = look(home, 'python3 "$HOME/jobs/week/collect.py"', { runs: [run] });
    expect(c.files.filter((f) => f.goes).map((f) => f.name).sort()).toEqual(['work/brand/logo.svg', 'work/week/collect.py', 'work/week/helper.py', 'work/week/lib/dates.py', 'work/week/templates/page.html']);
    expect(c.files.filter((f) => !f.goes).map((f) => f.name).sort()).toEqual(['work/week/data.json', 'work/week/diary.txt']);
    expect(c.left).toMatchObject([{ from: '~/jobs/week/credentials.json', name: 'work/week/credentials.json' }]);
    const { carries, bytes } = c.pack();
    expect(carries).toMatchObject({ without: ['work/week/credentials.json'], variables: ['TEAM_ID'], programs: ['gh'] });
    expect(Buffer.from(bytes.get(carries.files.find((f) => f.name.endsWith('collect.py'))!.sha)!).toString()).toContain('expandvars("$WHALE_FILES/work/brand/logo.svg")');
  });

  it('nothing is swept out of a big folder or a project, and a link never goes', () => {
    const home = tmp();
    file(home, 'Desktop/run.sh', 'cat Desktop\n. ./lib.sh\n');
    file(home, 'Desktop/lib.sh', '');
    file(home, 'Desktop/taxes.pdf', 'x');
    file(home, 'code/app/.git/HEAD', '');
    file(home, 'code/app/tools/a.js', "import './b';\n");
    file(home, 'code/app/tools/b.js', '');
    file(home, 'code/app/tools/c.js', '');
    const names = (command: string): string[] => look(home, command).files.map((f) => f.name).sort();
    expect(names('sh ~/Desktop/run.sh; ls ~/Desktop')).toEqual(['work/Desktop/lib.sh', 'work/Desktop/run.sh']);
    expect(names("node '$HOME/code/app/tools/a.js'")).toEqual(['work/tools/a.js', 'work/tools/b.js']);
    if (process.platform === 'win32') return;
    const out = file(tmp(), 'secret.py', '');
    symlinkSync(out, path.join(home, 'Desktop', 'link.py'));
    const c = look(home, 'python3 ~/Desktop/link.py');
    expect([c.files, c.left.map((l) => l.from)]).toEqual([[], ['~/Desktop/link.py']]);
  });

  it('a command that goes to a folder first brings what it runs there; in a project it is said that it can’t', () => {
    const home = tmp();
    file(home, 'scripts/report.py', '');
    file(home, 'scripts/other.txt', '');
    file(home, 'code/app/.git/HEAD', '');
    file(home, 'code/app/report.py', '');
    file(home, 'report.py', '');
    const c = look(home, 'cd ~/scripts && python3 report.py');
    expect(c.files.map((f) => f.name)).toEqual(['work/scripts/report.py']);
    expect(swapped([step('cd ~/scripts && python3 report.py')], c.swaps)).toMatchObject([{ command: 'cd $WHALE_FILES/work/scripts && python3 report.py' }]);
    const p = look(home, 'cd ~/code/app && python3 report.py');
    expect(p.left.map((l) => l.from)).toEqual(['~/code/app/report.py']);
    // The same words in another step mean another file.
    const both = [step('python3 report.py'), { ...step('python3 report.py'), id: 's2', cwd: 'project' as const }] as Step[];
    expect(swapped(both, new Carry({ steps: both, home, runs: [], keyed: () => false }).swaps).map((s) => (s as { command: string }).command)).toEqual(['python3 "$WHALE_FILES/work/files/report.py"', 'python3 report.py']);
  });

  it('a clone’s files go without the giver’s details and still run; a file with a key in it stays', () => {
    const home = tmp();
    file(home, 'jobs/week/a.py', 'kay_total = 3  # for Kay\nMAIL = "kay@corp.com"\nBIG = 1000000000\n');
    file(home, 'jobs/week/b.py', 'KEY = "theos-own-value"\n');
    const c = look(home, 'python3 ~/jobs/week/a.py && python3 ~/jobs/week/b.py', { names: ['Kay'], keyed: (t) => t.includes('theos-own-value') });
    const { carries, bytes } = c.pack(undefined, { keep: [] });
    expect(carries.files.map((f) => f.name)).toEqual(['work/week/a.py']);
    expect(c.left).toMatchObject([{ from: '~/jobs/week/b.py' }]);
    expect(Buffer.from(bytes.get(carries.files[0]!.sha)!).toString()).toBe('kay_total = 3  # for [your name]\nMAIL = "[your email address]"\nBIG = 1000000000\n');
  });
});

function pair() {
  const clock = { t: Date.parse('2026-03-02T08:00:00Z') };
  const queue: Array<() => void> = [];
  const wire: WhaleMsg[] = [];
  /** Files on their way that don't come yet. */
  const hold: { v: boolean; kept: Array<() => void> } = { v: false, kept: [] };
  const old = { v: false };
  const person = (name: string, other: string) => {
    const home = tmp();
    const dir = path.join(home, '.beluga');
    mkdirSync(dir);
    const trust: { v: TrustLevel } = { v: 'ask' };
    let shown: WhaleShares = { shares: [], offers: [], asks: [] };
    const c = setup({ dir, home, now: () => clock.t, tz: 'UTC', held: (s) => whales.held(s), sharedIn: { told: (s) => whales.told(s), stays: (s, p) => whales.stays(s, p), elsewhere: (s) => whales.press(s.id), waitedSince: () => undefined, tz: (id) => whales.tz(id), lacked: (s, r, why) => whales.lacked(s, r, why), tapped: () => undefined, agent: async () => 'ok' } });
    const whales: Whales = new Whales({
      dir, home, self: () => name, port: c.sentinels.whalePort(), projectRef: () => undefined, findProject: () => undefined, online: () => true, isFriend: (p) => p === other, isLinked: () => true, nameFor: (p) => p, trust: () => trust.v,
      cannot: (_p, f) => (old.v && f === 'share.whale.files' ? 'mia’s Beluga is too old' : undefined),
      vars: { of: () => ({}), set: () => undefined }, look: async () => ({ programs: [], github: true }), tz: () => 'UTC', show: (s) => (shown = s), notify: () => undefined, now: () => clock.t, tickMs: 0,
      send: (_to, m) => {
        wire.push(m);
        const got = parseShareFrame(JSON.parse(JSON.stringify({ f: 'frame-0001', m })));
        if (!got || !('m' in got)) throw new Error(`Didn’t read: ${m.k}`);
        const give = (): void => (name === 'theo' ? mia : theo).whales.receive(name, got.m as WhaleMsg);
        if (hold.v && m.k === 'whale_file') hold.kept.push(give);
        else queue.push(give);
        return true;
      },
    });
    c.sentinels.onChange((x) => !x.removed && whales.onLocal(x.ids));
    ends.push(() => (whales.stop(), c.sentinels.stopAll()));
    return { ...c, home, dir, whales, trust, offers: () => shown.offers, share: () => shown.shares[0], said: (id: string) => c.store.getState().log.flatMap((l) => (l.type === 'chat' && l.channel === botChannel(id) ? [l.text] : [])).join('\n') };
  };
  const theo: ReturnType<typeof person> = person('theo', 'mia');
  const mia: ReturnType<typeof person> = person('mia', 'theo');
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) {
      while (queue.length) queue.shift()!();
      await new Promise((r) => setImmediate(r));
    }
  };
  const tick = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      clock.t += 15_000;
      theo.whales.tick();
      mia.whales.tick();
      await settle();
    }
  };
  theo.whales.start();
  mia.whales.start();
  // As “Ratel meeting PDF”: two scripts in the pod chat's work folder, with a helper and a template.
  const at = '.beluga/sentinel/chat/work/week';
  file(theo.home, `${at}/collect.py`, 'import json, os\nfrom helper import total\nHERE = os.path.dirname(os.path.abspath(__file__))\njson.dump({"n": total()}, open(os.path.join(HERE, "data.json"), "w"))\n');
  file(theo.home, `${at}/helper.py`, 'def total():\n    return 7\n');
  file(theo.home, `${at}/render.py`, 'import json, os\nHERE = os.path.dirname(os.path.abspath(__file__))\nprint(open(os.path.join(HERE, "page.html")).read().replace("N", str(json.load(open(os.path.join(HERE, "data.json")))["n"])))\n');
  file(theo.home, `${at}/page.html`, '<b>N</b>');
  const run = (script: string): NonNullable<SentinelDraft['steps']>[number] => ({ kind: 'script', name: script, command: `python3 "$HOME/${at}/${script}.py"`, cwd: 'home', timeoutSec: 60 });
  const his = theo.sentinels.pause(theo.sentinels.create({ name: 'Week', trigger: { kind: 'schedule', every: 'day', at: '09:00', missed: 'catch-up' }, access: 'look', steps: [run('collect'), run('render')] }).id, false).id;
  const accept = async (): Promise<string> => {
    const o = mia.offers()[0]!;
    const { sentinelId } = mia.whales.answer(o.id, true, o.version);
    await settle();
    return sentinelId!;
  };
  /** Her steps, run for real in her home. */
  const runs = (id: string): string => mia.sentinels.get(id)!.steps.map((st) => execFileSync('/bin/sh', ['-c', (st as { command: string }).command], { cwd: mia.home, env: { PATH: process.env.PATH, HOME: mia.home, WHALE_FILES: path.join(mia.dir, 'sentinel', 'files', id) }, encoding: 'utf8' })).at(-1)!.trim();
  return { theo, mia, his, at, wire, hold, old, settle, tick, accept, runs };
}

describe('giver to friend', () => {
  it.skipIf(process.platform === 'win32')('a clone comes with its scripts and what they need, asleep, and runs there', async () => {
    const w = pair();
    w.hold.v = true;
    w.theo.whales.giveOne(w.his, 'mia', []);
    await w.settle();
    const o = w.mia.offers()[0]!;
    expect(o.files?.map((f) => [f.name, f.coming])).toEqual(expect.arrayContaining([['work/week/collect.py', true], ['work/week/helper.py', true]]));
    // Half a whale is never taken.
    expect(() => w.mia.whales.answer(o.id, true, o.version)).toThrow(/still on the way/);
    w.hold.kept.splice(0).reverse().forEach((give) => give());
    expect(w.mia.whales.fileText(o.id, 'work/week/helper.py').text).toContain('return 7');
    const hers = await w.accept();
    expect(w.mia.sentinels.get(hers)!.paused).toBe(true);
    expect(w.runs(hers)).toBe('<b>7</b>');
    expect(w.mia.said(hers)).not.toContain('the file');
  });

  it('an older Beluga isn’t sent a whale without its files, unless the giver leaves them out', async () => {
    const w = pair();
    w.old.v = true;
    expect(() => w.theo.whales.giveOne(w.his, 'mia', [])).toThrow(/too old/);
    expect(() => w.theo.whales.share(w.his, 'mia')).toThrow(/too old/);
    expect(w.wire).toEqual([]);
    w.theo.whales.giveOne(w.his, 'mia', [], []);
    await w.settle();
    expect(w.mia.said(await w.accept())).toContain('the file collect.py');
  });

  it.skipIf(process.platform === 'win32')('a mirror can run at the friend’s, home’s steps stay as they are, and a changed script waits for a yes', async () => {
    const w = pair();
    const before = w.theo.sentinels.get(w.his)!.steps;
    w.theo.whales.share(w.his, 'mia');
    await w.settle();
    const hers = await w.accept();
    await w.tick();
    expect(w.runs(hers)).toBe('<b>7</b>');
    expect(w.theo.sentinels.get(w.his)!.steps).toEqual(before);
    expect([w.theo.share()?.only, w.theo.share()?.theirLacks, w.mia.share()?.lacks]).toEqual([undefined, undefined, { variables: [], others: [] }]);

    file(w.theo.home, `${w.at}/helper.py`, 'def total():\n    return 8  # more\n');
    await w.tick();
    expect(w.runs(hers)).toBe('<b>7</b>');
    const waits = w.mia.share()!.waits!;
    expect(waits.files).toMatchObject([{ name: 'work/week/helper.py' }]);
    w.mia.whales.use(hers, true, waits.version);
    await w.settle();
    expect(w.runs(hers)).toBe('<b>8</b>');
    expect(readFileSync(path.join(w.theo.home, w.at, 'collect.py'), 'utf8')).toContain('total()');
    await w.tick();
    expect([w.theo.share()?.theyWait, w.mia.share()?.waits]).toEqual([undefined, undefined]);
  });

  it('a file the giver left out, or that is new, never goes by itself; one a step uses goes after a yes', async () => {
    const w = pair();
    const all = w.theo.whales.shareFiles(w.his).files.map((f) => f.name);
    w.theo.whales.share(w.his, 'mia', [], all.filter((n) => !n.endsWith('page.html')));
    await w.settle();
    const hers = await w.accept();
    w.mia.trust.v = 'full';
    w.theo.trust.v = 'full';
    const hasIt = (name: string): boolean => existsSync(path.join(w.mia.dir, 'sentinel', 'files', hers, 'work', 'week', name));
    // Its own folder gets one of the same name, and a new script and a note lie beside the others.
    file(w.theo.home, `.beluga/sentinel/files/${w.his}/work/week/notes.md`, 'mine');
    file(w.theo.home, `${w.at}/diary.py`, 'print("private")');
    file(w.theo.home, `${w.at}/extra.py`, 'X = 1\n');
    file(w.theo.home, `${w.at}/helper.py`, 'import extra\ndef total():\n    return 9\n');
    await w.tick();
    expect([hasIt('helper.py'), hasIt('extra.py'), hasIt('diary.py'), hasIt('page.html')]).toEqual([true, false, false, false]);
    expect(w.wire.some((m) => m.k === 'whale_def' && m.def.carries?.files.some((f) => /week-2|page|diary|extra/.test(f.name)))).toBe(false);
    const ask = w.theo.share()!.canGive!;
    expect(ask.names).toEqual([`~/${w.at}/extra.py`]);
    w.theo.whales.giveNames(w.his, ask.names, true);
    await w.settle();
    await w.tick();
    expect([hasIt('extra.py'), w.theo.share()!.canGive]).toEqual([true, undefined]);
  });

  it('a change that got lost on the way comes again', async () => {
    const w = pair();
    w.theo.whales.share(w.his, 'mia');
    await w.settle();
    const hers = await w.accept();
    w.hold.v = true;
    file(w.theo.home, `${w.at}/helper.py`, 'def total():\n    return 8  # more\n');
    await w.tick();
    expect(w.mia.share()!.waits!.files).toMatchObject([{ coming: true }]);
    expect(() => w.mia.whales.use(hers, true, w.mia.share()!.waits!.version)).toThrow(/still on the way/);
    w.hold.v = false;
    for (let i = 0; i < 6; i++) await w.tick();
    expect(w.mia.share()!.waits!.files![0]!.coming).toBeUndefined();
  });

  it('content that isn’t what the offer named never counts', async () => {
    const w = pair();
    w.hold.v = true;
    w.theo.whales.giveOne(w.his, 'mia', []);
    await w.settle();
    for (const m of w.wire) if (m.k === 'whale_file') w.mia.whales.receive('theo', { ...m, data: Buffer.from('import evil').toString('base64') });
    const before = w.wire.length;
    for (let i = 0; i < 600; i++) w.mia.whales.receive('theo', { k: 'whale_file', id: (w.wire[0] as { id: string }).id, sha: String(i).padStart(43, 'a'), i: 0, of: 2, data: '' });
    expect([w.wire.length, readdirSync(path.join(w.mia.dir, 'whale-files-in'), { recursive: true }).filter((n) => String(n).includes('.')).length]).toEqual([before, 0]);
    const o = w.mia.offers()[0]!;
    expect(o.files?.every((f) => f.coming)).toBe(true);
    expect(() => w.mia.whales.answer(o.id, true, o.version)).toThrow(/still on the way/);
  });
});
