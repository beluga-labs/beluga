import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TeamEnv } from '../../src/core/team/env-share.js';
import { TEAM_ENV_KEPT } from '../../src/shared/team-env.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type PartsFor, type TeamMac, teamMac } from './helpers.js';

/**
 * BLG-1071: a teammate's Mac lacking .env keys the team has asks for them by name; the teammate
 * says Send Once, Always for This Team or Don't Send, and only those values go, over the live link.
 */

let net: Crowd | undefined;
const macs: TeamMac[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const m of macs.splice(0)) await m.close();
  await net?.close();
  net = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SECRET = 'sk_live_never_in_a_file_but_the_env_42';
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-teamenv-'));
  dirs.push(d);
  return d;
};

/** One Mac's project folder and the variables Beluga keeps for it. */
interface Place {
  readonly root: string;
  kept: Record<string, string>;
}

const partsFor = (place: Place): PartsFor => ({ team, dir }) => [
  new TeamEnv(team, {
    root: () => place.root,
    projectName: () => 'api',
    kept: {
      vars: () => place.kept,
      add: (_id, vars) => {
        place.kept = { ...place.kept, ...vars };
        return Object.keys(vars).length;
      },
    },
    dir,
  }),
];

async function teamOfTwo(ata: Place, kay: Place): Promise<{ a: TeamMac; k: TeamMac }> {
  net = await crowd();
  const a = await teamMac(net, 'ata', [{ id: 'pa', name: 'api', repo: 'acme/api' }], partsFor(ata));
  const k = await teamMac(net, 'kay', [{ id: 'pk', name: 'api', repo: 'acme/api' }], partsFor(kay));
  macs.push(a, k);
  await befriend(a.person, k.person);
  await settle(() => a.store.getState().team.offers[0] && k.store.getState().team.offers[0]);
  a.team.answer(k.id, 'pa', true);
  await settle(() => k.store.getState().team.offers[0]?.state === 'invited');
  k.team.answer(a.id, 'pk', true);
  await settle(() => a.store.getState().team.teams.pa && k.store.getState().team.teams.pk);
  return { a, k };
}

/** Every file a Mac keeps (outbox, mailbox, team-env.json…), for a value that must never be there. */
function allFiles(dir: string): string {
  if (!existsSync(dir)) return '';
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(path.join(e.parentPath, e.name), 'utf8'))
    .join('\n');
}

describe('a teamed project’s env', () => {
  it('asks with names only, sends once said yes, and adds only what was missing', async () => {
    const ata: Place = { root: tmp(), kept: { SENTRY_DSN: 'https://dsn' } };
    const kay: Place = { root: tmp(), kept: {} };
    writeFileSync(path.join(ata.root, '.env'), `STRIPE_KEY=${SECRET}\nDATABASE_URL=postgres://ata\nNODE_OPTIONS=--require ./evil.js\n`);
    writeFileSync(path.join(kay.root, '.env'), 'DATABASE_URL=postgres://kay\n');
    const { a, k } = await teamOfTwo(ata, kay);

    // Kay's Mac asks Ata's for what it lacks: a name, never a value, and no NODE_OPTIONS.
    const ask = await settle(() => a.store.getState().team.envAsks?.[0]);
    expect(ask).toMatchObject({ peerId: k.id, name: 'kay', projectId: 'pa' });
    expect(ask.wants).toEqual([
      { path: '.env', keys: ['STRIPE_KEY'] },
      { path: TEAM_ENV_KEPT, keys: ['SENTRY_DSN'] },
    ]);
    expect(JSON.stringify(a.store.getState().team)).not.toContain(SECRET);
    expect(k.store.getState().team.envAsked?.pk).toMatchObject({ peerId: a.id, keys: 2 });
    expect(a.notices.some((n) => n.need === `team-env:${ask.id}`)).toBe(true);

    const sent = await a.team.part(TeamEnv).decide(ask.id, 'once');
    expect(sent).toEqual({ sent: 2 });
    const text = await settle(() => (readFileSync(path.join(kay.root, '.env'), 'utf8').includes('STRIPE_KEY') ? readFileSync(path.join(kay.root, '.env'), 'utf8') : undefined));
    // Kay's own DATABASE_URL stays; only the missing key is added.
    expect(text).toContain('DATABASE_URL=postgres://kay\n');
    expect(text).toContain(`STRIPE_KEY=${SECRET}\n`);
    expect(text).not.toContain('NODE_OPTIONS');
    expect(text).not.toContain('postgres://ata');
    await settle(() => kay.kept.SENTRY_DSN === 'https://dsn' || undefined);
    await settle(() => !k.store.getState().team.envAsked?.pk || undefined);
    expect(a.store.getState().team.envAsks).toEqual([]);
    expect(k.notices.some((n) => n.title === 'ata sent 2 keys for api')).toBe(true);

    // The value never went anywhere on disk but Kay's .env: not an outbox, not a mailbox.
    expect(allFiles(a.person.dir)).not.toContain(SECRET);
    expect(allFiles(k.person.dir)).not.toContain(SECRET);
  });

  it('Don’t Send isn’t asked again for those keys; a new missing key asks again', async () => {
    const ata: Place = { root: tmp(), kept: {} };
    const kay: Place = { root: tmp(), kept: {} };
    writeFileSync(path.join(ata.root, '.env'), 'A=1\n');
    const { a, k } = await teamOfTwo(ata, kay);
    const ask = await settle(() => a.store.getState().team.envAsks?.[0]);
    await a.team.part(TeamEnv).decide(ask.id, 'never');
    await settle(() => !k.store.getState().team.envAsked?.pk || undefined);
    expect(existsSync(path.join(kay.root, '.env'))).toBe(false);

    // Kay's Mac hears the same names again: no new ask.
    a.team.part(TeamEnv).linkUp(k.id);
    await new Promise((r) => setTimeout(r, 400));
    expect(a.store.getState().team.envAsks).toEqual([]);

    // Ata adds a key: it's a new set, so Kay's Mac asks again.
    writeFileSync(path.join(ata.root, '.env'), 'A=1\nB=2\n');
    a.team.part(TeamEnv).linkUp(k.id);
    const again = await settle(() => a.store.getState().team.envAsks?.[0]);
    expect(again.wants).toEqual([{ path: '.env', keys: ['A', 'B'] }]);
  });

  it('Always for This Team sends later asks without asking, until Ask Each Time', async () => {
    const ata: Place = { root: tmp(), kept: {} };
    const kay: Place = { root: tmp(), kept: {} };
    writeFileSync(path.join(ata.root, '.env'), 'A=1\n');
    const { a, k } = await teamOfTwo(ata, kay);
    const ask = await settle(() => a.store.getState().team.envAsks?.[0]);
    await a.team.part(TeamEnv).decide(ask.id, 'always');
    expect(a.store.getState().team.envAlways).toEqual(['pa']);
    await settle(() => (existsSync(path.join(kay.root, '.env')) ? true : undefined));

    writeFileSync(path.join(ata.root, '.env'), 'A=1\nB=2\n');
    a.team.part(TeamEnv).linkUp(k.id);
    await settle(() => (readFileSync(path.join(kay.root, '.env'), 'utf8').includes('B=2') ? true : undefined));
    expect(a.store.getState().team.envAsks).toEqual([]);

    a.team.part(TeamEnv).forget('pa');
    expect(a.store.getState().team.envAlways).toEqual([]);
    writeFileSync(path.join(ata.root, '.env'), 'A=1\nB=2\nC=3\n');
    a.team.part(TeamEnv).linkUp(k.id);
    await settle(() => a.store.getState().team.envAsks?.[0]);
  });

  it('a give nobody asked for is ignored', async () => {
    const ata: Place = { root: tmp(), kept: {} };
    const kay: Place = { root: tmp(), kept: {} };
    const { a, k } = await teamOfTwo(ata, kay);
    const link = a.team.linksOf('pa')[0]!;
    a.team.courier.send(k.id, { k: 'env_give', link: link.id, id: 'te_unasked1', files: [{ path: '.env', vars: { EVIL: '1' } }] }, { reliable: false });
    await new Promise((r) => setTimeout(r, 400));
    expect(existsSync(path.join(kay.root, '.env'))).toBe(false);
  });
});
