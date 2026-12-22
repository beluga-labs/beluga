import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { z } from 'zod';
import type { ModelServer, Runner } from '../shared/factory.js';
import { localSpeaker } from '../shared/agent-label.js';
import { loopbackOf } from '../shared/factory-models.js';

/**
 * A factory's model servers, found by themselves (BLG-1642): on start and every few minutes the
 * factory asks its own loopback. Ollama answers /api/tags on 11434; an OpenAI-compatible server
 * (llama.cpp, vLLM, LM Studio, Lucebox) answers GET /v1/models on a common port or one an admin
 * names. A 401 or 403 makes a server 'needs a key'. Each model a server has becomes one of the
 * factory's local runners, named "<factory> · <model>" ("Lucebox · Qwen3.8 Flash Next").
 *
 * A key an admin saves is kept as a secret on the factory (the same 0600 store as projects'
 * variables, project-env.ts) and is only used here: sent to the server on loopback and given to a
 * run on the factory. It is never in a view, a runner or a log.
 */

export const OLLAMA_PORT = 11434;
/** Where OpenAI-compatible servers usually listen. */
export const COMMON_PORTS: readonly number[] = [8000, 8080, 8081, 1234, 5000];
/** How often the factory looks again. */
export const DISCOVERY_EVERY_MS = 3 * 60_000;
const PROBE_TIMEOUT_MS = 1500;
/** A port that took the call and stayed silent (its server is busy, or the computer is) is asked again after these. */
const AGAIN_MS: readonly number[] = [2_000, 5_000, 15_000, 30_000];
const MAX_MODELS = 50;

export type FetchLike = (url: string, init: { readonly headers: Record<string, string>; readonly signal: AbortSignal }) => Promise<{ readonly status: number; json(): Promise<unknown> }>;

/** Where a key is kept: names only ever leave it (project-env.ts). */
export interface SecretStore {
  envFor(projectId: string): Readonly<Record<string, string>>;
  set(projectId: string, name: string, value: string | undefined): void;
}

/** The secret store's section for model servers' keys (not a project's id: those are never this). */
export const MODEL_KEYS = '_model-servers';
const keyName = (port: number): string => `PORT_${port}`;

const OllamaTags = z.object({ models: z.array(z.object({ name: z.string().min(1).max(200) }).passthrough()) }).passthrough();
const OpenAiModels = z.object({ data: z.array(z.object({ id: z.string().min(1).max(200) }).passthrough()) }).passthrough();

const host = '127.0.0.1';

/** Ask one port on loopback what it serves. Undefined: nothing there, or not a model server. 'silent': no answer in time. */
export async function probePort(port: number, opts: { readonly key?: string; readonly fetch?: FetchLike; readonly timeoutMs?: number; readonly ollamaPort?: number } = {}): Promise<Omit<ModelServer, 'hasKey' | 'named'> | 'silent' | undefined> {
  const kind = port === (opts.ollamaPort ?? OLLAMA_PORT) ? 'ollama' : 'openai';
  const url = kind === 'ollama' ? `http://${host}:${port}/api/tags` : `http://${host}:${port}/v1/models`;
  const fetcher = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? PROBE_TIMEOUT_MS);
  try {
    const res = await fetcher(url, { headers: opts.key ? { authorization: `Bearer ${opts.key}` } : {}, signal: ctl.signal });
    if (res.status === 401 || res.status === 403) return { port, kind, models: [], needsKey: true };
    if (res.status < 200 || res.status >= 300) return undefined;
    const body: unknown = await res.json();
    const names = kind === 'ollama' ? OllamaTags.safeParse(body).data?.models.map((m) => m.name) : OpenAiModels.safeParse(body).data?.data.map((m) => m.id);
    if (!names) return undefined;
    return { port, kind, models: [...new Set(names)].slice(0, MAX_MODELS), needsKey: false };
  } catch {
    return ctl.signal.aborted ? 'silent' : undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** The address a found server's runners run on: Ollama's bare one (Anthropic's format), else …/v1 (OpenAI's). */
export const serverEndpoint = (s: Pick<ModelServer, 'port' | 'kind'>): string => (s.kind === 'ollama' ? `http://${host}:${s.port}` : `http://${host}:${s.port}/v1`);

/** A found model's runner id: the same on every look, so a pick of it stays. */
export const foundRunnerId = (port: number, model: string): string => `found-${port}-${createHash('sha256').update(model).digest('hex').slice(0, 8)}`;

/** The runners a factory's found servers give: one per model, named "<factory> · <model>". */
export function foundRunners(servers: readonly ModelServer[], factory: string): Runner[] {
  return servers.flatMap((s) => (s.needsKey ? [] : s.models.map((model): Runner => ({ id: foundRunnerId(s.port, model), kind: 'local', endpoint: serverEndpoint(s), model, label: localSpeaker(factory, model).slice(0, 120), found: true }))));
}

const PortsFile = z.object({ ports: z.array(z.number().int().min(1).max(65535)).max(20).catch([]) });

export interface ModelDiscoveryDeps {
  /** Where the factory keeps its files: the ports admins named (model-ports.json). */
  readonly dir: string;
  readonly keys: SecretStore;
  readonly fetch?: FetchLike;
  /** The common ports to look at, and Ollama's (tests: their own). */
  readonly ports?: readonly number[];
  readonly ollamaPort?: number;
  readonly every?: number;
  /** How long a port may take to answer, and the waits before a silent one is asked again (tests: short). */
  readonly timeoutMs?: number;
  readonly againMs?: readonly number[];
  /** Told when what was found changes. */
  readonly onChange?: () => void;
}

/** Headers a member's request never takes to the server: its own key and the hop's. */
const DROPPED = new Set(['authorization', 'x-api-key', 'host', 'connection', 'proxy-authorization']);

/**
 * A key-adding proxy on the factory's loopback for a server that needs a key (BLG-1643): each request
 * goes on to the server with the saved key, read at each request. A member's tunnel to that port
 * reaches this instead, so the key stays on the factory.
 */
function keyProxy(port: number, key: () => string | undefined): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !DROPPED.has(k.toLowerCase())));
    const k = key();
    const out = http.request({ host, port, method: req.method, path: req.url, headers: { ...headers, ...(k ? { authorization: `Bearer ${k}` } : {}) } }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    });
    out.once('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    req.pipe(out);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => resolve(server));
  });
}

export class ModelDiscovery {
  private found: readonly ModelServer[] = [];
  private timer: NodeJS.Timeout | undefined;
  /** The early look for silent ports, and how many went without an answer. */
  private again: NodeJS.Timeout | undefined;
  private silentLooks = 0;
  private looking: Promise<readonly ModelServer[]> | undefined;
  private readonly proxies = new Map<number, Promise<http.Server>>();

  constructor(private readonly deps: ModelDiscoveryDeps) {}

  /**
   * A member's tunnel to one of the factory's runner ports (forward.ts serveMember): straight
   * to it, or through the key-adding proxy when a key is saved for it. The key never goes to the member.
   */
  memberConnect(port: number): net.Socket {
    if (!this.key(port)) return net.connect(port, host);
    let proxy = this.proxies.get(port);
    if (!proxy) {
      proxy = keyProxy(port, () => this.key(port));
      proxy.catch(() => this.proxies.delete(port));
      this.proxies.set(port, proxy);
    }
    const sock = new net.Socket();
    proxy.then(
      (server) => sock.connect((server.address() as net.AddressInfo).port, host),
      (err: unknown) => sock.destroy(err instanceof Error ? err : new Error(String(err))),
    );
    return sock;
  }

  /** Look now, and again every few minutes. */
  start(): this {
    void this.refresh();
    this.timer ??= setInterval(() => void this.refresh(), this.deps.every ?? DISCOVERY_EVERY_MS);
    this.timer.unref?.();
    return this;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    clearTimeout(this.again);
    this.again = undefined;
    for (const p of this.proxies.values()) void p.then((s) => s.close(), () => undefined);
    this.proxies.clear();
  }

  /** What the last look found (never a key). */
  servers(): readonly ModelServer[] {
    return this.found;
  }

  /**
   * The model a server runs now when it isn't `model` (BLG-1729). A server with one model at a time
   * (llama.cpp, Lucebox's) answers with that one whatever a request names. One that lists several, or
   * Ollama, goes by the name itself; one not found here says nothing.
   */
  runsInstead(endpoint: string, model: string): string | undefined {
    const at = loopbackOf(endpoint);
    const server = at && this.found.find((s) => s.port === at.port && s.kind === 'openai' && !s.needsKey);
    const [only, ...more] = server?.models ?? [];
    return only !== undefined && !more.length && only !== model ? only : undefined;
  }

  runners(factory: string): Runner[] {
    return foundRunners(this.found, factory);
  }

  /** Look at every port now. One look at a time: a second call shares the first. */
  refresh(): Promise<readonly ModelServer[]> {
    this.looking ??= this.look().finally(() => (this.looking = undefined));
    return this.looking;
  }

  /** The key saved for a runner's address, for a run on the factory only. */
  keyFor(endpoint: string): string | undefined {
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      return undefined;
    }
    if (url.hostname !== host && url.hostname !== 'localhost') return undefined;
    return this.key(Number(url.port || 80));
  }

  /** An admin names a port to look at, and maybe its key ('' removes the key). Answers what it found there. */
  async addServer(port: number, key?: string): Promise<ModelServer | undefined> {
    const named = this.named();
    if (!named.includes(port) && !this.common().includes(port)) this.writeNamed([...named, port]);
    if (key !== undefined) this.deps.keys.set(MODEL_KEYS, keyName(port), key.trim() || undefined);
    await this.refresh();
    return this.found.find((s) => s.port === port);
  }

  /** Forget a port an admin named, and its key. */
  async removeServer(port: number): Promise<void> {
    this.writeNamed(this.named().filter((p) => p !== port));
    this.deps.keys.set(MODEL_KEYS, keyName(port), undefined);
    await this.refresh();
  }

  private key(port: number): string | undefined {
    return this.deps.keys.envFor(MODEL_KEYS)[keyName(port)] || undefined;
  }

  private common(): readonly number[] {
    return this.deps.ports ?? [this.deps.ollamaPort ?? OLLAMA_PORT, ...COMMON_PORTS];
  }

  private named(): number[] {
    try {
      return PortsFile.parse(JSON.parse(readFileSync(path.join(this.deps.dir, 'model-ports.json'), 'utf8'))).ports;
    } catch {
      return [];
    }
  }

  private writeNamed(ports: readonly number[]): void {
    const file = path.join(this.deps.dir, 'model-ports.json');
    mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 });
    writeFileSync(`${file}.tmp`, `${JSON.stringify({ ports })}\n`, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  private async look(): Promise<readonly ModelServer[]> {
    const named = this.named();
    const ports = [...new Set([...this.common(), ...named])].sort((a, b) => a - b);
    let silent = false;
    const answers = await Promise.all(
      ports.map(async (port): Promise<ModelServer | undefined> => {
        const key = this.key(port);
        const s = await probePort(port, { ...(key ? { key } : {}), ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}), ...(this.deps.ollamaPort ? { ollamaPort: this.deps.ollamaPort } : {}), ...(this.deps.timeoutMs ? { timeoutMs: this.deps.timeoutMs } : {}) });
        // Busy, not gone: what it had stays (BLG-1724).
        if (s === 'silent') {
          silent = true;
          return this.found.find((f) => f.port === port);
        }
        return s ? { ...s, hasKey: Boolean(key), ...(named.includes(port) ? { named: true } : {}) } : undefined;
      }),
    );
    const found = answers.filter((s): s is ModelServer => s !== undefined);
    const changed = JSON.stringify(found) !== JSON.stringify(this.found);
    this.found = found;
    if (changed) this.deps.onChange?.();
    this.lookAgain(silent);
    return found;
  }

  /** While it runs, a silent port doesn't wait for the usual look, a few minutes away. */
  private lookAgain(silent: boolean): void {
    clearTimeout(this.again);
    this.again = undefined;
    this.silentLooks = silent ? this.silentLooks + 1 : 0;
    const wait = (this.deps.againMs ?? AGAIN_MS)[this.silentLooks - 1];
    if (!this.timer || wait === undefined) return;
    this.again = setTimeout(() => void this.refresh(), wait);
    this.again.unref?.();
  }
}
