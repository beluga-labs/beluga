import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store, initialState } from '../src/core/store.js';
import { ActionLog } from '../src/daemon/action-log.js';
import { ScreenCalls, Screens } from '../src/daemon/screen-calls.js';
import { DaemonServer, LETS_IN } from '../src/daemon/server.js';
import { stillWanted, whenAway } from '../src/ipc/coming-back.js';
import { HANDLERS } from '../src/ipc/handlers.js';
import { IPC_VERSION } from '../src/ipc/protocol.js';
import { SocketClient, type SocketLike } from '../src/ipc/socket-client.js';
import { waitFor } from './helpers.js';

/** A browser's page that outlives its link (BLG-2001; docs/web.md, Coming back). */

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of cleanup.splice(0).reverse()) await c();
});

/** A daemon with an empty state, and what a method does there. */
async function daemon(store = new Store(initialState('room'))) {
  const session = { store, intents: { subscribe: () => () => undefined }, attend: () => undefined, detach: () => undefined };
  const server = new DaemonServer({ session: session as never, token: 'a'.repeat(32), version: '1.0.0' });
  await server.listen();
  cleanup.push(() => server.close());
  return { server, store };
}

/** The web port's end of a browser's socket, in memory. */
class Line extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  readonly bufferedAmount = 0;
  constructor(readonly page: SocketLike & { heard: Array<Record<string, unknown>>; deaf: boolean }) {
    super();
  }
  send(text: string): void {
    queueMicrotask(() => {
      if (this.page.deaf) return;
      this.page.heard.push(JSON.parse(text) as Record<string, unknown>);
      this.page.onmessage?.({ data: text });
    });
  }
  close(code = 1000): void {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.emit('close', code);
    queueMicrotask(() => this.page.onclose?.({ code, reason: '' }));
  }
  terminate(): void {
    this.close(1006);
  }
}

const SCREEN = 'ab'.repeat(16);

/** A browser page of `session`; `net.server` is where its next socket goes (none: it can't be reached). */
async function page(first: DaemonServer, opts: { session?: string; screen?: string } = {}) {
  const net: { server: DaemonServer | undefined } = { server: first };
  const lines: Line[] = [];
  let wake: () => void = () => undefined;
  const connect = (): SocketLike => {
    const { server } = net;
    const like: Line['page'] = {
      get readyState() {
        return line.readyState;
      },
      heard: [],
      deaf: false,
      send: (data: string) => void (line.readyState === 1 && line.emit('message', Buffer.from(data), false)),
      close: (code?: number) => line.close(code),
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
    };
    const line = new Line(like);
    lines.push(line);
    queueMicrotask(() => {
      if (!server) return line.close(1006);
      server.adopt(line as never, opts.session ?? 'phone');
      like.onopen?.({});
    });
    return like;
  };
  const client = await SocketClient.connect({ url: 'ws://x', token: 'browser-session-cookie', kind: 'mac', version: '1.0.0', connect, comeBack: { screen: opts.screen ?? SCREEN, again: () => Promise.resolve('ws://x'), onWake: (w) => ((wake = w), () => undefined) } });
  cleanup.push(() => client.close());
  return { client, net, lines, wake: () => wake(), heard: (n = -1) => lines.at(n)!.page.heard, drop: () => lines.at(-1)!.terminate() };
}

/** `method` counts its runs; each waits until `go`. */
function handle(method: 'session.submit' | 'session.copyText', answer: () => unknown = () => true) {
  const ran: unknown[] = [];
  vi.spyOn(HANDLERS as Record<string, (...a: never[]) => unknown>, method).mockImplementation((_s: never, ...args: never[]) => {
    ran.push(args[0]);
    return answer();
  });
  return ran;
}
const rename = (store: Store, name: string): void => store.dispatch({ type: 'welcome', self: { peerId: 'me', name } as never });
const named = (client: SocketClient): string | undefined => client.store.getState().self?.name;

describe('what a page missed', () => {
  it('keeps the last actions up to a count and a length, and knows when one is missing', () => {
    const log = new ActionLog(3, 1000);
    for (let n = 1; n <= 5; n++) log.push(n, `a${n}`);
    expect(log.since(5, 5, 1000)).toEqual([]);
    expect(log.since(2, 5, 1000)).toEqual(['a3', 'a4', 'a5']);
    expect(log.since(1, 5, 1000)).toBeUndefined();
    // Ahead of us, longer than a whole state, or one was never logged.
    expect(log.since(9, 5, 1000)).toBeUndefined();
    expect(log.since(2, 5, 5)).toBeUndefined();
    expect(log.since(4, 6, 1000)).toBeUndefined();
    log.push(7, 'a7');
    expect(log.since(5, 7, 1000)).toBeUndefined();
    log.push(8, 'x'.repeat(2000));
    expect(log.since(7, 8, 9999)).toBeUndefined();
  });

  it('comes alone after a drop; after a restart the whole state does, and the page stays', async () => {
    const { server, store } = await daemon();
    const p = await page(server);
    const ended = vi.fn();
    p.client.onClose(ended);
    p.net.server = undefined;
    p.drop();
    await waitFor(() => p.client.link.state === 'away');
    rename(store, 'while away');
    p.net.server = server;
    p.wake();
    await waitFor(() => p.client.link.state === 'on');
    expect(p.heard().map((f) => f.t)).toContain('resumed');
    expect(named(p.client)).toBe('while away');
    // And it goes on from there.
    rename(store, 'after');
    await waitFor(() => named(p.client) === 'after');

    const again = await daemon();
    rename(again.store, 'restarted');
    p.net.server = again.server;
    p.drop();
    await waitFor(() => named(p.client) === 'restarted');
    expect(p.heard().map((f) => f.t)).toContain('welcome');
    expect(ended).not.toHaveBeenCalled();
  });
});

describe('what a page asked', () => {
  it('runs once, whether its link drops before the answer, while it runs, or before it went', async () => {
    const { server } = await daemon();
    let finish: (v: unknown) => void = () => undefined;
    const ran = handle('session.submit', () => (ran.length === 1 ? new Promise((r) => (finish = r)) : true));
    const p = await page(server);
    const first = p.client.api.session.submit('one');
    await waitFor(() => ran.length === 1);
    p.net.server = undefined;
    p.drop();
    await waitFor(() => p.client.link.state === 'away');
    const second = p.client.api.session.submit('two');
    expect(p.client.waiting.map((w) => w.args[0])).toEqual(['one', 'two']);
    p.net.server = server;
    p.wake();
    await expect(second).resolves.toBe(true);
    finish('done');
    await expect(first).resolves.toBe('done');
    // Answered, but the answer was lost on the way.
    p.lines.at(-1)!.page.deaf = true;
    const third = p.client.api.session.submit('three');
    await waitFor(() => ran.length === 3);
    p.drop();
    await expect(third).resolves.toBe(true);
    expect(ran).toEqual(['one', 'two', 'three']);
    expect(p.client.waiting).toEqual([]);
  });

  it('isn’t sent again to a daemon that restarted: you hear that it may have arrived', async () => {
    const { server } = await daemon();
    const ran = handle('session.submit', () => new Promise(() => undefined));
    const p = await page(server);
    const unsure = vi.fn();
    p.client.onUnsure(unsure);
    const sent = p.client.api.session.submit('one');
    await waitFor(() => ran.length === 1);
    p.net.server = (await daemon()).server;
    p.drop();
    await expect(sent).rejects.toThrow(/restarted/);
    expect(unsure.mock.calls[0]![0]).toMatchObject({ args: ['one'] });
    expect(ran).toEqual(['one']);
  });

  it('belongs to its browser: another one that names the page gets nothing of it', async () => {
    const { server } = await daemon();
    const ran = handle('session.copyText', () => `secret ${ran.length}`);
    const mine = await page(server, { session: 'phone' });
    await expect(mine.client.api.session.copyText('a', 'b')).resolves.toBe('secret 1');
    const other = await page(server, { session: 'hotel' });
    // The same page id and the same call id: it runs as its own, and the first page's link is left alone.
    await expect(other.client.api.session.copyText('a', 'b')).resolves.toBe('secret 2');
    expect(mine.client.link.state).toBe('on');
  });

  it('keeps answers only until the page has them, and never runs one again whose answer was too long to keep', async () => {
    const calls = new ScreenCalls(10);
    const run = vi.fn((text: string) => () => Promise.resolve(text));
    await calls.answer('1', run('short'), () => 'gone');
    await calls.answer('2', run('much too long'), () => 'gone');
    await new Promise((r) => setImmediate(r));
    await expect(calls.answer('2', () => Promise.reject(new Error('ran twice')), () => 'gone')).resolves.toBe('gone');
    calls.done(3);
    expect(calls.size).toBe(0);
  });

  it('knows a page again only by the record it was told of: one forgotten, and made again while its welcome got lost, has none of its calls', () => {
    const screens = new Screens(0);
    const gone = (): void => undefined;
    const first = screens.join('s', SCREEN, gone);
    expect(screens.join('s', SCREEN, gone, first.id).known).toBe(true);
    screens.clear();
    // The page still names the one it knew, twice: the first welcome never reached it.
    expect(screens.join('s', SCREEN, gone, first.id).known).toBe(false);
    const again = screens.join('s', SCREEN, gone, first.id);
    expect(again.known).toBe(false);
    expect(screens.join('s', SCREEN, gone, again.id).known).toBe(true);
  });

  it('waits for the link when you wrote it, and isn’t done much later when you pressed it', () => {
    expect(whenAway('session.submit', true, 9999)).toBe('wait');
    expect(whenAway('workspaces.scratch', false, 0)).toBe('refuse');
    expect(whenAway('workspaces.merge', false, 0)).toBe('wait');
    expect(stillWanted('workspaces.merge', 10 * 60_000)).toBe(false);
    expect(stillWanted('session.submit', 24 * 3600_000)).toBe(true);
  });
});

it('a screen of your computers, or the app’s own, is never given a page to go on with', async () => {
  const { server, store } = await daemon();
  const hello = { t: 'hello', token: 'a'.repeat(32), ipc: IPC_VERSION, kind: 'mac', version: '1', caps: [], resume: { screen: SCREEN } };
  const link = Object.assign(new EventEmitter(), { isOpen: true, heard: [] as string[], send: (t: string) => void link.heard.push(t), close: () => undefined, terminate: () => undefined, ping: () => undefined });
  server.adoptMachine(link as never, JSON.stringify(hello), { kind: 'device', id: 'a1b2c3d4e5f60718', name: 'MacBook' } as never);
  const ws = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const heard: string[] = [];
  Object.assign(ws, { OPEN: 1, readyState: 1, bufferedAmount: 0, send: (t: string) => void heard.push(t), close: () => undefined, terminate: () => undefined });
  // A browser whose session isn't known.
  server.adopt(ws as never);
  ws.emit('message', Buffer.from(JSON.stringify(hello)), false);
  rename(store, 'x');
  for (const said of [link.heard, heard]) {
    const welcome = said.map((t) => JSON.parse(t) as Record<string, unknown>).find((f) => f.t === 'welcome');
    expect(welcome).toBeDefined();
    expect(welcome).not.toHaveProperty('boot');
  }
});

it('a phone’s page can’t let in another phone or computer, which would outlast its being turned off', () => {
  for (const method of ['companion.pair.start', 'companion.pair.approve', 'machines.pair.start', 'machines.invite.start']) expect(LETS_IN.test(method)).toBe(true);
  for (const method of ['companion.full.ask', 'machines.list', 'session.submit']) expect(LETS_IN.test(method)).toBe(false);
});
