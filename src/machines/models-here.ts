import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type { Session } from '../core/session.js';
import { belugaHome } from '../core/home.js';
import { needForwarder } from './forward.js';
import { needMachines } from './registry.js';

/**
 * A computer's local models on this Mac (BLG-1532): Use Its Models Here listens on a free
 * 127.0.0.1 port here and carries each request to the computer's Ollama (its own 127.0.0.1:11434)
 * over Beluga's link (forward.ts openPort), so no tunnel or port is opened there. It adds a local
 * endpoint named after the computer ("build-box's models") pointing at that port: its models show
 * in the picker like any endpoint's, greyed while the computer is offline.
 *
 * The port asks for a key of its own, made here and kept as the endpoint's key in ~/.beluga/env.json
 * (0600), so another program or user here can't use it unasked. The key is taken off each request
 * before it goes on. The port stays the same across restarts when it's free.
 */

/** What a computer serves that can be used here, and its port there. */
export const REMOTE_MODELS: Readonly<Record<string, { readonly port: number; readonly label: string }>> = {
  ollama: { port: 11434, label: 'Ollama' },
};

export interface ModelsHereEntry {
  readonly machineId: string;
  /** Which of REMOTE_MODELS. */
  readonly remote: string;
  /** The local endpoint it added (env.json). */
  readonly endpointId: string;
  /** Its port here. */
  readonly port: number;
}

/** What Settings and the computer's page show (never the key). */
export interface ModelsHereView extends ModelsHereEntry {
  readonly name: string;
  readonly address: string;
}

export interface ModelsHereDeps {
  /** ~/.beluga/models-here.json */
  readonly file: string;
  /** A computer you drive: its name. */
  readonly computer: (id: string) => { readonly name: string } | undefined;
  readonly openPort: (machineId: string, port: number) => Promise<Duplex>;
  /** env.json's endpoints (EnvVars). */
  readonly saveEndpoint: (change: { readonly id?: string; readonly label: string; readonly baseUrl: string; readonly key?: string; readonly models?: readonly string[] }) => string;
  readonly removeEndpoint: (id: string) => void;
  readonly endpoint: (id: string) => { readonly key?: string } | undefined;
  /** Look at the endpoints again (the picker updates). */
  readonly look: () => Promise<void>;
  readonly log?: (line: string) => void;
}

const address = (port: number): string => `http://127.0.0.1:${port}`;

function readEntries(file: string): ModelsHereEntry[] {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { entries?: unknown };
    if (!Array.isArray(raw.entries)) return [];
    return raw.entries.filter((e): e is ModelsHereEntry => !!e && typeof e === 'object' && typeof (e as ModelsHereEntry).machineId === 'string' && typeof (e as ModelsHereEntry).endpointId === 'string' && Number.isInteger((e as ModelsHereEntry).port) && typeof (e as ModelsHereEntry).remote === 'string');
  } catch {
    return [];
  }
}

/** The key a request carries: x-api-key, or Authorization: Bearer. */
function keyOf(req: http.IncomingMessage): string {
  const x = req.headers['x-api-key'];
  if (typeof x === 'string' && x) return x;
  const auth = req.headers.authorization ?? '';
  return auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
}

const sameKey = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Headers that belong to one hop, or to this port's key: never passed on. */
const HOP = new Set(['authorization', 'x-api-key', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'host']);

export class ModelsHere {
  private readonly servers = new Map<string, http.Server>();
  private entries: ModelsHereEntry[];

  constructor(private readonly deps: ModelsHereDeps) {
    this.entries = readEntries(deps.file);
  }

  /** Listen again for what was used here before (the same ports when free). Gone endpoints are dropped. */
  async start(): Promise<void> {
    for (const e of [...this.entries]) {
      if (!this.deps.endpoint(e.endpointId) || !this.deps.computer(e.machineId)) {
        this.forget(e.machineId);
        continue;
      }
      await this.listen(e).catch((err: unknown) => this.deps.log?.(`models-here: couldn't listen for ${e.machineId}: ${err instanceof Error ? err.message : String(err)}`));
    }
  }

  list(): ModelsHereView[] {
    return this.entries.filter((e) => this.deps.endpoint(e.endpointId)).map((e) => ({ ...e, name: this.deps.computer(e.machineId)?.name ?? 'Your computer', address: address(e.port) }));
  }

  /** The port's key, for Copy Key. */
  key(machineId: string): string {
    const e = this.entries.find((x) => x.machineId === machineId);
    const key = e && this.deps.endpoint(e.endpointId)?.key;
    if (!key) throw new Error('Its models aren’t used here');
    return key;
  }

  /** Use computer `machineId`'s models here (`remote`: which server there, Ollama). → what it added. */
  async useHere(machineId: string, remote = 'ollama'): Promise<ModelsHereView> {
    const computer = this.deps.computer(machineId);
    if (!computer) throw new Error('That isn’t one of your computers');
    if (!REMOTE_MODELS[remote]) throw new Error(`Beluga can use ${Object.values(REMOTE_MODELS).map((r) => r.label).join(', ')} from a computer for now`);
    const had = this.entries.find((e) => e.machineId === machineId);
    if (had && this.deps.endpoint(had.endpointId) && this.servers.has(machineId)) return this.list().find((v) => v.machineId === machineId)!;
    await this.close(machineId);
    const key = randomBytes(24).toString('hex');
    const label = `${computer.name.slice(0, 30)}’s models`;
    // A free port (the one it had, when it had one).
    const server = await this.serve(machineId, remote, had?.port ?? 0);
    const port = (server.address() as net.AddressInfo).port;
    const endpointId = this.deps.saveEndpoint({ ...(had && this.deps.endpoint(had.endpointId) ? { id: had.endpointId } : {}), label, baseUrl: address(port), key, models: [] });
    this.keep([...this.entries.filter((e) => e.machineId !== machineId), { machineId, remote, endpointId, port }]);
    await this.deps.look();
    return this.list().find((v) => v.machineId === machineId)!;
  }

  /** Stop using its models here: the endpoint goes and the port closes. */
  async stop(machineId: string): Promise<void> {
    const e = this.entries.find((x) => x.machineId === machineId);
    await this.close(machineId);
    if (!e) return;
    if (this.deps.endpoint(e.endpointId)) this.deps.removeEndpoint(e.endpointId);
    this.forget(machineId);
    await this.deps.look();
  }

  /** Close every port (the daemon stops); what's used stays for next time. */
  async closeAll(): Promise<void> {
    await Promise.all([...this.servers.keys()].map((id) => this.close(id)));
  }

  private async listen(e: ModelsHereEntry): Promise<void> {
    if (this.servers.has(e.machineId)) return;
    const server = await this.serve(e.machineId, e.remote, e.port);
    const port = (server.address() as net.AddressInfo).port;
    if (port === e.port) return;
    // Its port was taken: the endpoint follows the new one.
    const endpoint = this.deps.endpoint(e.endpointId);
    this.deps.saveEndpoint({ id: e.endpointId, label: `${this.deps.computer(e.machineId)?.name.slice(0, 30) ?? 'Computer'}’s models`, baseUrl: address(port), ...(endpoint?.key ? { key: endpoint.key } : {}) });
    this.keep(this.entries.map((x) => (x.machineId === e.machineId ? { ...x, port } : x)));
  }

  private async close(machineId: string): Promise<void> {
    const server = this.servers.get(machineId);
    this.servers.delete(machineId);
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private forget(machineId: string): void {
    this.keep(this.entries.filter((e) => e.machineId !== machineId));
  }

  private keep(entries: ModelsHereEntry[]): void {
    this.entries = entries;
    mkdirSync(path.dirname(this.deps.file), { recursive: true });
    const tmp = `${this.deps.file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ entries }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.deps.file);
  }

  /** The port here: a request with the key goes to the computer's server, without the key. */
  private async serve(machineId: string, remote: string, port: number): Promise<http.Server> {
    const there = REMOTE_MODELS[remote]!.port;
    const server = http.createServer((req, res) => void this.carry(machineId, there, req, res));
    const tryOn = (p: number): Promise<void> =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen({ host: '127.0.0.1', port: p, exclusive: true }, () => {
          server.off('error', reject);
          resolve();
        });
      });
    await tryOn(port).catch((err: NodeJS.ErrnoException) => {
      if (port && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) return tryOn(0);
      throw err;
    });
    this.servers.set(machineId, server);
    return server;
  }

  private async carry(machineId: string, there: number, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const fail = (status: number, message: string): void => {
      if (res.headersSent) return void res.destroy();
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: status === 401 ? 'authentication_error' : 'api_error', message } }));
    };
    const e = this.entries.find((x) => x.machineId === machineId);
    const want = e && this.deps.endpoint(e.endpointId)?.key;
    if (!want || !sameKey(keyOf(req), want)) return fail(401, 'This port asks for its key (Copy Key in Beluga)');
    const name = this.deps.computer(machineId)?.name ?? 'That computer';
    let stream: Duplex;
    try {
      stream = await this.deps.openPort(machineId, there);
    } catch (err) {
      return fail(502, `${name} can’t be reached: ${err instanceof Error ? err.message : String(err)}`);
    }
    const headers: http.OutgoingHttpHeaders = { host: `127.0.0.1:${there}` };
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && v !== undefined) headers[k] = v;
    // One agent for this one stream (agent: false would make its own, which dials TCP itself).
    const agent = new http.Agent({ keepAlive: false });
    agent.createConnection = () => stream as net.Socket;
    const up = http.request({ method: req.method, path: req.url, headers, agent });
    up.on('response', (answer) => {
      const back: http.OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(answer.headers)) if (!HOP.has(k) && v !== undefined) back[k] = v;
      res.writeHead(answer.statusCode ?? 502, back);
      answer.pipe(res);
    });
    up.on('error', (err) => { this.deps.log?.(`models-here: ${err.message}`); fail(502, `Nothing answers on ${name}’s port ${there}. Is Ollama running there?`); });
    res.on('close', () => {
      up.destroy();
      stream.destroy();
    });
    req.pipe(up);
  }
}

/** One ModelsHere per daemon session (BLG-1532), made when first used. */
const all = new WeakMap<object, ModelsHere>();
export function modelsHere(s: Session): ModelsHere {
  let it = all.get(s);
  if (!it) {
    const machines = needMachines(s);
    it = new ModelsHere({
      file: modelsHereFile(belugaHome()),
      computer: (id) => machines.book.get(id),
      openPort: (id, port) => needForwarder(s).openPort(id, port),
      saveEndpoint: (change) => s.env.saveEndpoint(change),
      removeEndpoint: (id) => s.env.removeEndpoint(id),
      endpoint: (id) => s.env.endpoints().find((e) => e.id === id),
      look: () => s.local.look(),
    });
    all.set(s, it);
  }
  return it;
}

export const modelsHereFile = (belugaDir: string): string => path.join(belugaDir, 'models-here.json');
export const hasModelsHere = (belugaDir: string): boolean => existsSync(modelsHereFile(belugaDir));
