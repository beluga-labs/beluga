import type { ChildProcess } from 'node:child_process';
import { spawn } from '../core/proc.js';
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { Resolver, getServers } from 'node:dns/promises';
import { request } from 'node:https';
import path from 'node:path';
import { belugaEnv, runnable } from '../core/beluga-env.js';
import { belugaHome } from '../core/home.js';

/**
 * How friends reach the host. `p2p`: direct only (hyperdht). `auto`: direct, plus a
 * Cloudflare (then ngrok) relay as the fallback. `cloudflared` / `ngrok`: relay only.
 * `none`: your local network only.
 */
export type TunnelKind = 'auto' | 'p2p' | 'ngrok' | 'cloudflared' | 'none';

/** Whether this setting offers direct peer-to-peer connections. */
export const offersDirect = (kind: TunnelKind): boolean => kind === 'auto' || kind === 'p2p';

export interface Tunnel {
  readonly kind: Exclude<TunnelKind, 'auto' | 'p2p' | 'none'>;
  readonly publicUrl: string;
  close(): void;
}

export interface TunnelOptions {
  readonly onProgress?: (msg: string) => void;
  /** What it's doing now: getting cloudflared (the first time; `bytes` so far), or opening the tunnel. */
  readonly onStep?: (step: 'tool' | 'tunnel', bytes?: number) => void;
  /** Called if the tunnel process dies after it was up. */
  readonly onDied?: (reason: string) => void;
}

const TIMEOUT_MS = 45_000;
/** Quick-tunnel hostnames; excludes api.trycloudflare.com, which appears in cloudflared's error output. */
export const CLOUDFLARE_URL = /(https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com)/;
/** A stand-in (BELUGA_CLOUDFLARED) says any address. */
const STAND_IN_URL = /(https?:\/\/[\w.:-]+)/;
export const NGROK_URL = /"url":"(https:\/\/[^"]+)"/;

/** Every tunnel process we spawned, so none outlive Beluga (they expose your hub publicly). */
const children = new Set<ChildProcess>();

export function closeAllTunnels(): void {
  for (const child of children) child.kill();
  children.clear();
}
process.once('exit', closeAllTunnels);

/** Cloudflare opens only so many quick tunnels for one network in a while: asking again soon only makes it longer. */
export class TunnelBusy extends Error {
  override name = 'TunnelBusy';
}

function waitForUrl(child: ChildProcess, pattern: RegExp, name: string, onDied?: (reason: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buffered = '';
    const timer = setTimeout(() => {
      child.kill();
      fail(new Error(`${name} did not report a public URL within ${TIMEOUT_MS / 1000}s`));
    }, TIMEOUT_MS);
    function fail(err: Error): void {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
    const scan = (chunk: Buffer): void => {
      if (settled) return;
      // Keep the tail so a URL split across two chunks is still found.
      buffered = (buffered + chunk.toString()).slice(-4096);
      const match = pattern.exec(buffered);
      if (match?.[1]) {
        clearTimeout(timer);
        settled = true;
        resolve(match[1]);
      }
    };
    child.stdout?.on('data', scan);
    child.stderr?.on('data', scan);
    child.once('error', (err) => fail(new Error(`${name} could not start: ${err.message}`)));
    child.once('exit', (code) => {
      children.delete(child);
      if (settled) onDied?.(`${name} stopped (code ${code})`);
      else fail(/\b429\b|too many requests/i.test(buffered) ? new TunnelBusy(`${name}: too many tunnels from this network lately`) : new Error(`${name} exited (code ${code})`));
    });
  });
}

function launch(program: string, given: readonly string[]): ChildProcess {
  const [cmd, args] = runnable(program, given);
  const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  return child;
}

async function startNgrok(port: number, opts: TunnelOptions): Promise<Tunnel> {
  const child = launch('ngrok', ['http', String(port), '--log', 'stdout', '--log-format', 'json']);
  const publicUrl = await waitForUrl(child, NGROK_URL, 'ngrok', opts.onDied);
  return { kind: 'ngrok', publicUrl, close: () => child.kill() };
}

/** ngrok at a domain of your account, which stays the same. Needs ngrok 3 and its sign-in on this computer. */
export async function openNgrokAt(url: string, port: number, opts: TunnelOptions = {}): Promise<{ close(): void }> {
  const child = launch('ngrok', ['http', String(port), '--url', url, '--log', 'stdout', '--log-format', 'json']);
  try {
    await waitForUrl(child, NGROK_URL, 'ngrok', opts.onDied);
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : String(err)}. Check that ngrok 3 is installed and signed in here, and that the domain is your account’s`);
  }
  return { close: () => void child.kill() };
}

async function startCloudflaredWith(bin: string, port: number, opts: TunnelOptions): Promise<Tunnel> {
  const child = launch(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`]);
  let why: string | undefined;
  child.once('spawn', () => opts.onStep?.('tunnel'));
  const publicUrl = await waitForUrl(child, belugaEnv('CLOUDFLARED') === bin ? STAND_IN_URL : CLOUDFLARE_URL, 'cloudflared', opts.onDied && ((reason) => opts.onDied?.(why ?? reason)));
  // A quick tunnel's name can vanish while cloudflared keeps running (Cloudflare drops it after
  // the Mac sleeps): kill it then, so onDied fires and whoever opened it opens a fresh one.
  const watch = watchTunnel(publicUrl, () => {
    why = 'cloudflared’s public name stopped answering';
    child.kill();
  });
  child.once('exit', () => watch.stop());
  return {
    kind: 'cloudflared',
    publicUrl,
    close: () => {
      watch.stop();
      child.kill();
    },
  };
}

/** Whether a URL answers at all: a page, a redirect, or a WebSocket server's 426. Cloudflare's 530 (no tunnel) doesn't count. */
async function answers(url: string, timeoutMs = 8_000): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    return res.status < 500 || res.status === 426;
  } catch {
    return false;
  }
}

/** What a tunnel's own name is checked against: when this doesn't answer either, the Mac is offline, not the tunnel dead. */
const CONTROL_URL = 'https://www.cloudflare.com/cdn-cgi/trace';
/** Whether the internet answers here at all. */
export const online = (): Promise<boolean> => answers(CONTROL_URL, 5_000);

export interface WatchOptions {
  /** How often the name is checked (and the clock watched for a sleep). */
  readonly intervalMs?: number;
  /** Misses in a row, while the internet answers, before the tunnel counts as dead. */
  readonly misses?: number;
  /** How long a fresh name may take to resolve before misses count. */
  readonly graceMs?: number;
  readonly answers?: (url: string) => Promise<boolean>;
}

/**
 * Keep checking a tunnel's public URL; `onDead` once it stops answering while the internet still
 * does. Checked every minute, and at once after the clock jumps (the Mac woke up from sleep).
 */
export function watchTunnel(publicUrl: string, onDead: () => void, opts: WatchOptions = {}): { stop(): void } {
  const interval = opts.intervalMs ?? 60_000;
  const needed = opts.misses ?? 2;
  const graceMs = opts.graceMs ?? 3 * 60_000;
  const check = opts.answers ?? answers;
  const started = Date.now();
  let seen = false;
  let missed = 0;
  let busy = false;
  let stopped = false;
  let last = Date.now();
  const tick = async (): Promise<void> => {
    if (busy || stopped) return;
    busy = true;
    try {
      if (await check(publicUrl)) {
        seen = true;
        missed = 0;
        return;
      }
      if (!seen && Date.now() - started < graceMs) return;
      // Offline isn't dead: a new tunnel couldn't do better.
      if (!(await check(CONTROL_URL))) return;
      if (++missed >= needed && !stopped) {
        stopped = true;
        clearInterval(timer);
        onDead();
      }
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => {
    const now = Date.now();
    const slept = now - last > interval * 2;
    last = now;
    void tick().then(() => {
      // Just woke: look again soon instead of a minute later, cloudflared needs a moment to reconnect.
      if (slept && missed > 0 && !stopped) setTimeout(() => void tick(), Math.min(interval, 15_000)).unref?.();
    });
  }, interval);
  timer.unref?.();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}

/**
 * Where a downloaded cloudflared goes. Windows needs the .exe: spawn() can't run a file without
 * it, so the relay never started there (ENOENT, BLG-1190).
 */
export function managedCloudflaredPath(home: string, platform: NodeJS.Platform = process.platform): string {
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  return join(home, 'bin', platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
}

/**
 * The cloudflared binary npm installed, or else one downloaded on first use. The Mac app doesn't
 * bundle it (BLG-383) and can't write inside itself, so that one goes to ~/.beluga/bin.
 */
async function managedCloudflared({ onProgress, onStep }: TunnelOptions): Promise<string> {
  const pkg = await import('cloudflared');
  if (existsSync(pkg.bin)) return pkg.bin;
  const bin = managedCloudflaredPath(belugaHome());
  if (existsSync(bin)) return bin;
  onProgress?.('Downloading Cloudflare tunnel helper (one-time)…');
  onStep?.('tool', 0);
  mkdirSync(path.dirname(bin), { recursive: true });
  return downloaded(bin, pkg.install, (bytes) => onStep?.('tool', bytes));
}

/** The download didn't come: blocked, broken off, or standing still. */
export class DownloadFailed extends Error {
  override name = 'DownloadFailed';
}
const DOWNLOAD_LOOK_MS = 400;
/** No new bytes for this long: it has stopped, whatever the connection says. */
const DOWNLOAD_STALL_MS = 30_000;

/** Fetch it beside its place and move it there whole: one that broke off must never be taken for the program. */
export async function downloaded(bin: string, install: (to: string) => Promise<string>, onBytes: (bytes: number) => void, stallMs = DOWNLOAD_STALL_MS): Promise<string> {
  const part = `${bin}.part`;
  const clear = (): void => [part, `${part}.tgz`].forEach((f) => rmSync(f, { force: true }));
  clear();
  let last = { bytes: 0, at: Date.now() };
  let watch: NodeJS.Timeout | undefined;
  try {
    const stalled = new Promise<never>((_, reject) => {
      watch = setInterval(() => {
        const bytes = [`${part}.tgz`, part].map((f) => statSync(f, { throwIfNoEntry: false })?.size ?? 0).find((n) => n > 0) ?? 0;
        if (bytes > last.bytes) onBytes((last = { bytes, at: Date.now() }).bytes);
        else if (Date.now() - last.at > stallMs) reject(new Error('the download stood still'));
      }, Math.min(DOWNLOAD_LOOK_MS, stallMs / 2));
    });
    await Promise.race([install(part), stalled]);
    renameSync(part, bin);
    return bin;
  } catch (err) {
    clear();
    throw new DownloadFailed(`cloudflared could not be downloaded: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    clearInterval(watch);
  }
}

async function startCloudflared(port: number, opts: TunnelOptions): Promise<Tunnel> {
  // A stand-in for it (the tests', or one you keep elsewhere).
  const own = belugaEnv('CLOUDFLARED');
  if (own) return startCloudflaredWith(own, port, opts);
  try {
    return await startCloudflaredWith('cloudflared', port, opts);
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes('could not start')) throw err;
  }
  return startCloudflaredWith(await managedCloudflared(opts), port, opts);
}

/**
 * Asked for a fresh name one by one: they hear of it seconds apart. This network's own name server comes last, as one
 * that is asked too early answers "there is none" for minutes, to your phone on the same Wi-Fi too.
 */
const PUBLIC_DNS = ['1.1.1.1', '8.8.8.8', '9.9.9.9'];
/** Once they all know it, the rest do a moment later. */
const SETTLE_MS = 2_000;
/** A name server here that still doesn't know it by then is no reason to wait: the phone may well use another. */
const OWN_DNS_MS = 20_000;

/** The address this name server has for it, false when it has none, undefined when it can't be asked. */
async function known(server: string, host: string): Promise<string | false | undefined> {
  try {
    const resolver = new Resolver({ timeout: 2_500, tries: 1 });
    resolver.setServers([server]);
    return (await resolver.resolve4(host))[0] ?? false;
  } catch (err) {
    return ['ENOTFOUND', 'ENODATA', 'ESERVFAIL'].includes((err as NodeJS.ErrnoException).code ?? '') ? false : undefined;
  }
}

/** Whether a fresh tunnel name answers wherever it's asked for; undefined: this network lets nobody ask the public name servers. */
async function answersAnywhere(url: URL): Promise<boolean | undefined> {
  const found = await Promise.all(PUBLIC_DNS.map((server) => known(server, url.hostname)));
  if (found.includes(false)) return false;
  const address = found.find((a): a is string => typeof a === 'string');
  if (!address) return undefined;
  return new Promise((resolve) => {
    const req = request(url, { lookup: (_host, opts, done) => (opts.all ? (done as unknown as (e: null, a: object[]) => void)(null, [{ address, family: 4 }]) : done(null, address, 4)), timeout: 5_000 }, (res) => {
      res.resume();
      resolve((res.statusCode ?? 500) < 500);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
    req.end();
  });
}

/**
 * Fresh quick-tunnel hostnames take a while to resolve. Poll until the hub answers
 * (a websocket server replies 426 to plain HTTP) so we never hand out a dead link.
 */
export async function waitUntilReachable(publicUrl: string, timeoutMs = 120_000, intervalMs = 1_000): Promise<boolean> {
  // A stand-in's name is known to whoever made it up.
  if (belugaEnv('CLOUDFLARED')) return true;
  const deadline = Date.now() + timeoutMs;
  const url = new URL(publicUrl);
  let publicly = url.hostname.endsWith('.trycloudflare.com');
  while (Date.now() < deadline) {
    const anywhere = publicly ? await answersAnywhere(url) : undefined;
    if (anywhere) {
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      const until = Math.min(deadline, Date.now() + OWN_DNS_MS);
      while (Date.now() < until && (await Promise.all(getServers().map((server) => known(server, url.hostname)))).includes(false)) await new Promise((r) => setTimeout(r, intervalMs * 2));
      return true;
    }
    if (anywhere === undefined) {
      publicly = false;
      if (await answers(publicUrl, 5_000)) return true;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

/**
 * Expose the local hub to the internet through a relay. `auto` prefers a free Cloudflare
 * quick tunnel (no account; downloaded automatically) and falls back to ngrok. `p2p` and
 * `none` need no relay. (Direct connections are the hub's job: `hub.listenP2P()`.)
 */
export async function openTunnel(kind: TunnelKind, port: number, opts: TunnelOptions = {}): Promise<Tunnel | undefined> {
  if (kind === 'none' || kind === 'p2p') return undefined;
  if (kind === 'ngrok') return startNgrok(port, opts);
  if (kind === 'cloudflared') return startCloudflared(port, opts);
  const errors: string[] = [];
  for (const start of [() => startCloudflared(port, opts), () => startNgrok(port, opts)]) {
    try {
      return await start();
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  throw new Error(`Could not open a tunnel: ${errors.join('; ')}`);
}
