import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { launchBoard } from '../src/core/board/launch.js';
import { launchGateway } from '../src/core/gateway/launch.js';
import { launchThreads } from '../src/core/threads/launch.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { startHub, type Hub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { attach, waitFor } from './helpers.js';

/** People with real sessions, hosts, worktrees, threads and tasks, and a fake agent: what may start a run that works freely in a main folder (tests/main-folder-senders.test.ts). */
export const keys = deriveKeys(generateSecret());
export const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

export interface World {
  hub: Hub;
  base: string;
  sessions: Session[];
  stops: Array<() => void>;
}

export async function world(): Promise<World> {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-main-world-')));
  process.env.BELUGA_HOME = path.join(base, 'beluga-home');
  mkdirSync(process.env.BELUGA_HOME, { recursive: true });
  return { hub: await startHub({ keys }), base, sessions: [], stops: [] };
}

export async function end(w: World): Promise<void> {
  for (const s of w.stops.splice(0)) s();
  for (const s of w.sessions.splice(0)) await s.stop();
  await w.hub.close();
}

export type Script = (input: AgentRunInput, n: number) => Promise<string> | string;

export interface PersonOpts {
  readonly repo?: boolean;
  readonly free?: boolean;
  readonly script?: Script;
  readonly gateway?: boolean;
  readonly board?: boolean;
  readonly threads?: boolean;
  readonly steers?: boolean;
  /** Reuse this folder for the workspaces (a restart). */
  readonly home?: string;
}

export async function person(w: World, name: string, o: PersonOpts = {}) {
  const root = realpathSync(mkdtempSync(path.join(w.base, `${name}-share-`)));
  const home = o.home ?? path.join(w.base, name, 'home');
  const dir = path.join(w.base, name, 'code', 'app');
  let workspaces: WorkspaceManager | undefined;
  if (o.repo) {
    mkdirSync(dir, { recursive: true });
    if (!o.home) {
      git(dir, 'init', '-b', 'main');
      git(dir, 'config', 'commit.gpgsign', 'false');
      git(dir, 'config', 'user.email', `${name}@test`);
      git(dir, 'config', 'user.name', name);
      writeFileSync(path.join(dir, 'README.md'), '# app\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-m', 'init');
    }
    const files = new WorkspaceStore(home);
    files.saveConfig({ roots: [], projects: [dir], hidden: [] });
    workspaces = new WorkspaceManager(files);
    await workspaces.refresh();
  }
  const shares = new ShareService([{ name: 'proj', root, writable: false }]);
  const store = new Store(initialState('test', 'ask', { ...(o.free ? { mainFolderChats: 'free' as const } : {}), agentThreads: true }));
  const client = new PeerClient({ url: `ws://127.0.0.1:${w.hub.port}`, keys, profile: { name, shares: shares.infos, agent: true }, reconnect: false });
  const runs: AgentRunInput[] = [];
  const terminals: AgentRunInput[] = [];
  const session = new Session({
    client,
    store,
    shares,
    agentCwd: root,
    requestTimeoutMs: 4000,
    agentTimeoutMs: 8000,
    zoom: async () => ({ ok: true, message: '' }),
    copy: async () => undefined,
    hasGh: async () => false,
    findPr: async () => undefined,
    saveSettings: () => undefined,
    ...(workspaces ? { workspaces } : {}),
    createAgent: (): AgentBackend => ({
      run: async (input) => {
        runs.push(input);
        return o.script ? o.script(input, runs.length) : 'ok';
      },
      terminal: async (input: AgentRunInput) => (terminals.push(input), {} as never),
    }),
  });
  session.start();
  w.sessions.push(session);
  const screen = attach(session);
  await waitFor(() => store.getState().self, 4000);
  if (o.gateway) w.stops.push(launchGateway({ session, store, demo: true }));
  if (o.board) w.stops.push(launchBoard({ session, store, demo: false }));
  if (o.threads) w.stops.push(launchThreads(session, { wakeMs: 20 }));
  if (workspaces) await session.workspaces!.refresh();
  const project = () => store.getState().projects.find((p) => p.root)!;
  const mainChat = async (title = 'Main') => {
    const ws = (await session.workspaces!.newChat(project().id, title, undefined, { quiet: true }))!;
    return { ws, channel: `ws:${ws.id}` };
  };
  /** As a person types it in the app. */
  const type = (text: string, channel: string) => screen.api.session.submit(text, { channel } as never);
  const idle = (channel: string) => waitFor(() => !session.host.runningIn(channel), 6000);
  return { name, session, store, screen, runs, terminals, workspaces, dir, home, root, project, mainChat, type, idle, id: () => session.selfId, state: store.getState };
}
export type Person = Awaited<ReturnType<typeof person>>;

export const together = (...people: Person[]) => waitFor(() => people.every((p) => p.state().peers.length === people.length && p.state().self), 6000);

/** Whether a run works freely in a main folder. */
export const isFree = (run: AgentRunInput): boolean => Boolean(run.place?.mainFolder) && !run.place?.askOnly;
