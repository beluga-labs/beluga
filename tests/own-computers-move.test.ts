import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAsAsker } from '../src/core/client-context.js';
import { needsProjects } from '../src/core/bring.js';
import { bringFirst } from '../src/ipc/bring-first.js';
import { BringCourier } from '../src/machines/bring-courier.js';
import { mentionedProjects } from '../src/machines/bring-mentioned.js';
import { startOf } from '../src/workspaces/chat-start.js';
import { DEVICE, beluga, cleanUp, moves } from './own-computers.js';

cleanUp();
describe('a worktree that goes to another computer of yours', () => moves(DEVICE));

describe('a project you @mention in a chat on another computer of yours', () => {
  it('goes there with its commits not pushed and its changes not committed, and is known there the next time', async () => {
    const git = (dir: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
    const mac = await beluga('mac');
    const there = await beluga('there', DEVICE);
    const root = path.join(mac.base, 'code', 'shop');
    mkdirSync(root, { recursive: true });
    git(root, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(root, 'README.md'), '# shop\n');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'start');
    writeFileSync(path.join(root, 'README.md'), '# shop, changed\n');

    const say = async (text: string): Promise<string> => {
      Object.assign(process.env, mac.env);
      const courier = new BringCourier({ call: (_m, method, args) => there.caller.call(method, ...args), backoffMs: [5] });
      const bring = await mentionedProjects(text, { projects: () => [{ name: 'shop', root }], friends: () => [], offer: (r, p) => courier.offer(r, p) });
      Object.assign(process.env, there.env);
      const got = runAsAsker(DEVICE, () => bringFirst(there.session, text, bring, () => needsProjects(text)!.get(() => undefined, 'ws:chat-1')));
      courier.follow('there', bring!.flatMap((p) => (p.offer ? [p.offer.id] : [])));
      return got;
    };
    expect(await say('fix the readme of @shop')).toContain('is the project "shop" here');
    const here = there.store.getState().projects.find((p) => p.name === 'shop')!;
    expect(git(here.root, 'rev-parse', 'main')).toBe(git(root, 'rev-parse', 'main'));
    expect(git(here.root, 'show', `${git(here.root, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/not-committed')}:README.md`)).toBe('# shop, changed');
    expect(await startOf(here.root, 'chat-1')).toBeUndefined();

    git(root, 'commit', '-q', '-am', 'more');
    await say('and again @shop');
    expect(there.store.getState().projects.filter((p) => p.root)).toHaveLength(1);
    expect(git(here.root, 'rev-parse', 'main')).toBe(git(root, 'rev-parse', 'main'));
  });

  it('that can’t be sent, as a Plastic one, is the one of its name that is there', async () => {
    const there = await beluga('there', DEVICE);
    const root = path.join(there.base, 'game');
    mkdirSync(root);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    await there.c.addProject(root);
    const ask = (name: string): Promise<string> => runAsAsker(DEVICE, () => bringFirst(there.session, `look at @${name}`, [{ name, cannot: 'plastic' }], () => needsProjects(`look at @${name}`)!.get(() => undefined, 'ws:chat-1')));
    expect(await ask('game')).toContain('is the project "game" here');
    await expect(ask('other')).rejects.toThrow(/Plastic project/);
  });
});
