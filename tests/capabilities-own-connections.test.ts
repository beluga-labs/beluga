import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXTERNAL_ACCESS } from '../src/external/coverage.js';
import { mcpLinks } from '../src/capabilities/adapters/mcp-link.js';
import { SIGN_IN_FILE, SignInFile } from '../src/capabilities/adapters/sign-in-file.js';
import type { McpServer } from '../src/capabilities/domain/server.js';
import { OwnConnections } from '../src/capabilities/own-connections.js';
import { SignIns } from '../src/capabilities/sign-ins.js';
import { type Experiment, experimentOn } from '../src/shared/experiments.js';
import { type HttpFixture, httpFixture } from './mcp-http-fixture.js';
import { type OAuthFixture, oauthFixture } from './mcp-oauth-fixture.js';

/** Beluga's own connections as Settings drives them (BLG-10): the switch, the rows, the accounts. */

let web: OAuthFixture;
let open: HttpFixture;
let file: string;
let on: boolean;
let toggled: () => void;
let asked: number;
const made: OwnConnections[] = [];

beforeEach(async () => {
  [web, open] = await Promise.all([oauthFixture(), httpFixture()]);
  file = path.join(mkdtempSync(path.join(os.tmpdir(), 'own-')), SIGN_IN_FILE);
  on = true;
  asked = 0;
});
afterEach(async () => {
  for (const m of made.splice(0)) m.close();
  await Promise.all([web.close(), open.close()]);
});

const at = (name: string, url: string, extra: Partial<McpServer> = {}): McpServer => ({ runtime: 'claude', name, label: name, from: 'user', except: [], reach: { kind: 'http', url, headers: {} }, ...extra });
function own(more: readonly McpServer[] = []): OwnConnections {
  const signIns = new SignIns(new SignInFile(file));
  const servers = [at('web', web.url), at('web', web.url, { runtime: 'codex' }), at('open', open.url, { except: ['grow'] }), at('gone', 'http://127.0.0.1:1/mcp'), at('quiet', `${open.url}/off`, { off: true }), ...more];
  const made1 = new OwnConnections({
    on: () => on,
    watch: (listener) => ((toggled = listener), () => undefined),
    folders: () => [],
    signIns,
    sources: { servers: async () => (asked++, servers), skills: async () => [], accounts: (url) => signIns.accounts(url) },
    open: mcpLinks({ vars: () => process.env, home: os.tmpdir(), fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) }),
  });
  made.push(made1);
  return made1;
}
async function settled(o: OwnConnections): ReturnType<OwnConnections['view']> {
  for (;;) {
    const view = await o.view();
    if (!view.busy) return view;
    await new Promise((r) => setTimeout(r, 10));
  }
}
const rowOf = async (o: OwnConnections, name: string) => (await settled(o)).rows.find((r) => r.name === name)!;
async function signIn(o: OwnConnections, id: string, account?: string): Promise<void> {
  const started = await o.signIn(id, account);
  if (!('url' in started)) throw new Error(JSON.stringify(started));
  await fetch(started.url);
  await settled(o);
}

describe('Beluga’s own connections', () => {
  it('lists each server once, with who has it, how it is, its tools and why it doesn’t connect', async () => {
    const view = await settled(own());
    expect(view.rows.map((r) => [r.name, r.status, r.tools, r.canSignIn])).toEqual([
      ['gone', 'failed', undefined, false],
      ['open', 'connected', 1, false],
      ['quiet', 'off', undefined, false],
      ['web', 'needs-auth', undefined, true],
    ]);
    expect(view.rows[0]!.error).toMatch(/fetch failed|ECONNREFUSED/);
    expect(view.rows[3]!.sources).toEqual([{ runtime: 'claude', from: 'user' }, { runtime: 'codex', from: 'user' }]);
  });

  it('signs in, adds an account, renames and removes, and shows no token or address', async () => {
    const o = own();
    await signIn(o, (await rowOf(o, 'web')).id);
    const ann = await rowOf(o, 'web');
    expect(ann).toMatchObject({ status: 'connected', tools: 2, account: { name: 'ann@example.com' } });
    web.user = 'bob@example.com';
    await signIn(o, ann.id);
    const both = (await settled(o)).rows.filter((r) => r.account);
    expect(both.map((r) => r.name)).toEqual(['web (ann@example.com)', 'web (bob@example.com)']);
    o.rename(both[1]!.account!.id, 'Work');
    expect((await settled(o)).rows.map((r) => r.name)).toContain('web (Work)');
    const answer = JSON.stringify(await settled(o));
    expect([...web.given, web.url].filter((secret) => answer.includes(secret))).toEqual([]);
    o.remove(both[0]!.account!.id);
    expect(await rowOf(o, 'web')).toMatchObject({ account: { name: 'Work' }, status: 'connected' });
  });

  it('turned off while a sign-in registers: no page opens, and no token is on disk', async () => {
    const o = own();
    const { id } = await rowOf(o, 'web');
    let go!: () => void;
    web.hold = { path: '/register', until: new Promise<void>((resolve) => (go = resolve)) };
    const started = o.signIn(id);
    expect((await o.view()).rows.find((r) => r.name === 'web')).toMatchObject({ signingIn: true });
    on = false;
    toggled();
    go();
    expect(await started).toHaveProperty('error');
    expect([web.exchanges(), existsSync(file)]).toEqual([0, false]);
  });

  it('offers no sign-in where the settings have their own key, and says that the key was refused', async () => {
    const o = own([at('keyed', web.url, { reach: { kind: 'http', url: web.url, headers: { Authorization: 'Bearer old' } } })]);
    const row = await rowOf(o, 'keyed');
    expect(row).toMatchObject({ status: 'failed', canSignIn: false, error: expect.stringContaining('refused the key') });
    expect(await o.signIn(row.id)).toHaveProperty('error');
  });

  it('turned off: every connection closes and the sign-ins stay, until you remove them', async () => {
    const o = own();
    await signIn(o, (await rowOf(o, 'web')).id);
    expect(open.sessions() + web.sessions()).toBe(2);
    const waiting = await o.signIn((await rowOf(o, 'web')).id);
    on = false;
    toggled();
    expect(await o.view()).toEqual({ on: false, rows: [], signIns: 1, busy: false });
    expect(o.catalog).toBeUndefined();
    // The page it was waiting for has nowhere to come back to.
    await expect(fetch((waiting as { url: string }).url).then((r) => r.text())).rejects.toThrow();
    on = true;
    expect(await rowOf(o, 'web')).toMatchObject({ status: 'connected', account: { name: 'ann@example.com' } });
    on = false;
    toggled();
    o.removeAll();
    expect((await o.view()).signIns).toBe(0);
    expect(readFileSync(file, 'utf8')).not.toContain('access-');
  });

  it('off, it asks no agent and reaches no server', async () => {
    on = false;
    const o = own();
    await o.view(true);
    expect(await o.signIn('x')).toHaveProperty('error');
    expect([asked, open.seen.length, web.seen.length, o.catalog]).toEqual([0, 0, 0, undefined]);
  });

  it('is off on a new install, and no agent turns it on or signs in by itself', () => {
    expect(experimentOn(undefined, 'capabilities' satisfies Experiment)).toBe(false);
    expect(EXTERNAL_ACCESS['session.setPrefs']).toBe('gated');
    expect(EXTERNAL_ACCESS['capabilities.signIn']).toHaveProperty('refused');
  });
});
