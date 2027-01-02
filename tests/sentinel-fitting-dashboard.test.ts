import { describe, expect, it } from 'vitest';
import { type Dashboard, MAX_TILES } from '../src/core/sentinel/dashboard-model.js';
import { fittingDashboard } from '../src/core/sentinel/fitting-dashboard.js';
import { fakeShell, setup, until } from './sentinel-fakes.js';

/** Which dashboard a whale's numbers go on when you say yes to them (docs/sentinel-bots.md §8). */

const board = (name: string, ...whales: string[]): Dashboard => ({ id: name, name, compare: 'previous', createdAt: 1, updatedAt: 1, tiles: whales.map((w, i) => ({ id: `${name}${i}`, kind: 'number', width: 1, metric: { sentinelId: w, metric: 'n' } })) });
const whale = { whaleId: 'me', project: 'My-App', siblings: new Set(['sib', 'sib2']), tiles: 2 };
const pick = (dashboards: Dashboard[], f: Parameters<typeof fittingDashboard>[1] = whale) => fittingDashboard(dashboards, f)?.name;

describe('the dashboard that fits a whale', () => {
  const other = board('Other', 'x', 'x', 'x');
  it('is the one that shows it, then the one with most of its project’s, then the one named after the project, else none', () => {
    const few = board('Few', 'sib');
    const most = board('Most', 'x', 'sib', 'sib2');
    // Put there by you: it wins over all that Beluga would pick.
    expect(pick([other, most, board('my app'), board('Yours', 'me')])).toBe('Yours');
    expect(pick([other, few, board('my app'), most])).toBe('Most');
    expect(pick([other, board('my app 2'), board('my app')])).toBe('my app');
    expect(pick([other, board('Everything', 'x')])).toBeUndefined();
  });

  it('with no project, is the general one, never a project’s', () => {
    const loose = { whaleId: 'me', siblings: new Set<string>(), tiles: 1 };
    expect(pick([other, board('Everything', 'x')], loose)).toBe('Everything');
    expect(pick([other], loose)).toBeUndefined();
    expect(pick([other, board('Mine', 'me')], loose)).toBe('Mine');
  });

  it('has the room for its tiles', () => {
    expect(pick([board('Full', ...Array.from({ length: MAX_TILES - 1 }, () => 'sib')), board('My App')])).toBe('My App');
  });
});

describe('saying yes to a whale’s numbers', () => {
  it('puts them on its project’s dashboard, or a new one, says which, and moves nothing', async () => {
    const s = setup({ shell: fakeShell(() => ({ exitCode: 0, output: '{"n":1}' })).shell });
    const { dashboards, voice, chats } = s.sentinels;
    const made = (name: string, projectId?: string) =>
      s.sentinels.create({ name, ...(projectId ? { projectId } : {}), trigger: { kind: 'manual' }, steps: [{ kind: 'script', name: 'Ask', command: 'x', cwd: 'home', timeoutSec: 30 }, { kind: 'measure', name: 'Keep', from: 'previous', metrics: [{ name: 'n', label: 'N', pick: '$.n' }] }] });
    const saysYes = async (id: string): Promise<string> => {
      s.sentinels.start(id, 'you');
      await until(() => chats.askOf(id)?.offer === 'tile');
      const before = dashboards.list().flatMap((d) => d.tiles.map((t) => `${d.id}/${t.id}`));
      const ask = chats.askOf(id)!;
      voice.answer(id, ask.id, ask.choices[0]!);
      expect(dashboards.list().flatMap((d) => d.tiles.map((t) => `${d.id}/${t.id}`))).toEqual(expect.arrayContaining(before));
      return dashboards.list().filter((d) => d.tiles.some((t) => t.metrics?.some((m) => m.sentinelId === id))).map((d) => d.name).join();
    };
    const api = made('Api one', 'api');
    const first = dashboards.create('Somewhere');
    const apis = dashboards.create('Numbers');
    dashboards.addTile(first.id, { kind: 'divider', title: 'x' });
    dashboards.addTile(apis.id, { kind: 'says', sentinelId: api.id });
    const second = made('Api two', 'api');
    expect(await saysYes(second.id)).toBe('Numbers');
    expect(await saysYes(made('Landing', 'land').id)).toBe('landing');
    expect(await saysYes(made('Loose').id)).toBe('Overview');
    const said = s.store.getState().log.flatMap((l) => (l.type === 'chat' && l.byAgent ? [l.text] : []));
    for (const name of ['Numbers', 'landing', 'Overview']) expect(said.some((t) => t.includes(`“${name}”`))).toBe(true);
  });
});
