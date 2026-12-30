import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachineView } from '../src/machines/machines.js';

/**
 * Work started on another computer that fails while you're elsewhere (BLG-1435): it stays, failed,
 * with what you sent and what you added meanwhile, and Try Again sends them all once it's made.
 */

const toasts: string[] = [];
let client: { store: { getState: () => unknown }; call: (method: string, ...args: unknown[]) => Promise<unknown> };

vi.mock('../packages/mac/src/lib/beluga.js', () => ({ toast: (_c: unknown, text: string) => void toasts.push(text), useBeluga: () => ({}) }));
vi.mock('../packages/mac/src/lib/actions.js', () => ({ useActions: () => ({}) }));
vi.mock('../packages/mac/src/machines/pane-clients.js', () => ({ ensureMachine: () => undefined, machineClientOf: () => client }));
vi.mock('../packages/mac/src/machines/use-machines.js', () => ({ currentMachines: () => [], refreshMachines: () => undefined }));
vi.mock('../packages/mac/src/chat/RunsOn.js', () => ({ runsOnFor: () => undefined }));
vi.mock('../packages/mac/src/chat/my-agent.js', () => ({ runtimeIn: () => 'claude' }));

// Its React-side imports stay out of the core's typecheck (CSS modules): typed here by what's used.
type StartThere = (d: { home: never; windowUi: never; go: (v: unknown) => void }, m: MachineView, p: { id: string; name: string } | undefined, what: { kind: 'worktree'; text: string; opts: object }, how: { runtime: string }) => Promise<boolean>;
const { startThere } = (await import('../packages/mac/src/machines/start-there.js' as string)) as { startThere: StartThere };
const { hideStart, queueOnStart, resetStarts, startsNow } = await import('../packages/mac/src/machines/starts.js');

const box = { id: 'm1', name: 'build-box', platform: 'linux', status: 'online', skew: 'same', info: { at: Date.now(), runtimes: [{ id: 'claude', state: 'ready' }] } } as unknown as MachineView;
const home = { store: { getState: () => ({ view: { kind: 'overview' }, projects: [], prefs: {} }) }, call: async () => null } as never;

describe('a start that fails while you are elsewhere', () => {
  beforeEach(() => {
    resetStarts();
    toasts.length = 0;
  });

  it('keeps its first and queued messages, and Try Again sends them', async () => {
    let fail!: (e: Error) => void;
    const calls: Array<[string, unknown[]]> = [];
    client = {
      store: { getState: () => ({ projects: [], view: { kind: 'overview' } }) },
      call: (method, ...args) => {
        calls.push([method, args]);
        return new Promise((_, reject) => (fail = reject));
      },
    };
    const go = vi.fn();
    const started = startThere({ home, windowUi: {} as never, go }, box, undefined, { kind: 'worktree', text: 'fix the login bug', opts: {} }, { runtime: 'claude' });
    await vi.waitFor(() => expect(calls.map(([m]) => m)).toContain('workspaces.startWorktree'));

    // You go elsewhere, and add a message from its row's page meanwhile.
    const [s] = startsNow();
    hideStart(s!.id);
    queueOnStart(s!.id, 'and add a test');
    fail(new Error('No space left on device'));
    expect(await started).toBe(false);

    const [kept] = startsNow();
    expect(kept).toMatchObject({ phase: 'failed', error: 'No space left on device', shown: false, first: 'fix the login bug', queued: ['and add a test'] });
    expect(toasts.join()).toMatch(/kept/);
    expect(kept!.retry).toBeTypeOf('function');

    // Try Again: it reaches the computer, makes it, and sends what waited, in order.
    client = {
      store: { getState: () => ({ projects: [], view: { kind: 'overview' } }) },
      call: async (method, ...args) => {
        calls.push([method, args]);
        return method === 'workspaces.startWorktree' ? 'ws-9' : null;
      },
    };
    (home as { call: unknown }).call = async () => box;
    kept!.retry!();
    await vi.waitFor(() => expect(startsNow().map((x) => x.error ?? x.phase)).toEqual([]));
    await vi.waitFor(() => expect(calls.filter(([m]) => m === 'session.submit').map(([, a]) => a[0])).toEqual(['and add a test']));
    expect(go).not.toHaveBeenCalled();
  });
});

describe('new work in a project the other computer can’t clone', () => {
  beforeEach(() => resetStarts());

  it('has the project sent from here, and starts in it (BLG-1905)', async () => {
    const origin = 'https://github.com/team/shop.git';
    const there: Array<[string, unknown[]]> = [];
    const answers: Record<string, unknown> = {
      'machines.ready.start': { id: 'r1', computer: 'build-box', project: 'shop', origin, state: 'failed', steps: [{ id: 'clone', label: 'Cloning shop', state: 'failed', error: 'no sign-in for it' }] },
      'workspaces.moveProjectLand': 'p-there',
      'workspaces.startWorktree': 'ws-9',
    };
    client = { store: { getState: () => ({ projects: [], view: { kind: 'overview' } }) }, call: async (method, ...args) => (there.push([method, args]), answers[method] ?? null) };
    const here: Record<string, unknown> = { 'projects.origin': origin, 'workspaces.moveProject': { token: 't1', chunks: 1 }, 'workspaces.moveChunk': 'data' };
    const mac = { store: { getState: () => ({ view: { kind: 'overview' }, projects: [{ id: 'p1', name: 'shop', root: '/code/shop', workspaces: [{ id: 'main-1' }] }], prefs: {} }) }, call: async (method: string) => here[method] ?? null } as never;
    expect(await startThere({ home: mac, windowUi: {} as never, go: () => undefined }, box, { id: 'p1', name: 'shop' }, { kind: 'worktree', text: 'fix the cart', opts: {} }, { runtime: 'claude' })).toBe(true);
    expect(there.find(([m]) => m === 'workspaces.moveProjectLand')?.[1]).toEqual(['t1', 'shop', origin]);
    expect(there.find(([m]) => m === 'workspaces.startWorktree')?.[1][0]).toBe('p-there');
  });
});
