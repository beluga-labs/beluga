import path from 'node:path';
import type { CodexServerEntry } from '../../../capabilities/adapters/codex-servers.js';
import type { ServerSetup } from '../../../capabilities/domain/setup.js';
import type { McpServerRow, McpSignIn, McpTurned } from '../../../shared/mcp.js';
import type { CodexConnection } from './app-server.js';

/**
 * Your Codex MCP servers for Settings › Agent › MCP servers (BLG-518), through Codex's own
 * app-server, so they're what your Codex runs get (they read ~/.codex/config.toml themselves):
 *  - the list: `mcpServerStatus/list` (each server tried, its tools and sign-in state), with
 *    `config/read` for which are turned off and where each is set (yours or a project's);
 *  - signing in: `mcpServer/oauth/login` gives the page for your browser, and Codex waits on
 *    localhost for it to come back (`mcpServer/oauthLogin/completed`); Codex keeps the token;
 *  - on and off: `config/value/write` of `mcp_servers.<name>.enabled` in the file it's set in.
 * Shapes as codex-cli 0.166's `app-server generate-ts` writes them (checked against a real one).
 */

/** How long Codex gets to try every server (each has its own startup timeout, 10 s by default). */
const LIST_MS = 45_000;
/** How long a sign-in waits for you in the browser. */
const SIGN_IN_MS = 5 * 60_000;
const WRITE_MS = 15_000;

/** One server as `mcpServerStatus/list` says it (v2 McpServerStatus, the parts used here). */
export interface CodexMcpStatus {
  readonly name: string;
  readonly runtimeStatus?: 'notStarted' | 'starting' | 'connected' | 'authenticationRequired' | 'failed' | 'cancelled' | 'disabled' | null;
  readonly pluginId?: string | null;
  /** Set for a web server (only those can be signed in to). */
  readonly httpOrigin?: string | null;
  readonly tools?: Readonly<Record<string, unknown>>;
  readonly toolsError?: string | null;
  readonly serverInfo?: { readonly description?: string | null } | null;
  readonly authStatus?: 'unknown' | 'unsupported' | 'notLoggedIn' | 'bearerToken' | 'oAuth';
}

interface ConfigEntry {
  readonly enabled?: boolean;
  readonly url?: string;
  readonly command?: string;
  readonly args?: unknown;
  readonly env?: unknown;
}
type Origin = { readonly name?: { readonly type?: string; readonly file?: string; readonly dotCodexFolder?: string } };
/** One file Codex read, and why it uses nothing of it (a project you don't trust). */
interface Layer {
  readonly name?: Origin['name'];
  readonly config?: ConfigRead['config'];
  readonly disabledReason?: string | null;
}
interface ConfigRead {
  readonly config?: { readonly mcp_servers?: Readonly<Record<string, ConfigEntry>> | null };
  readonly origins?: Readonly<Record<string, Origin | undefined>>;
  readonly layers?: readonly Layer[] | null;
}

/** Codex's names for MCP servers are TOML keys: a dotted key path must not break on one. */
const SAFE_NAME = /^[\w-]{1,100}$/;

export class CodexMcp {
  private readonly signIns = new Map<string, { readonly conn: CodexConnection; readonly done: Promise<boolean> }>();

  constructor(
    private readonly connect: (cwd: string) => Promise<CodexConnection>,
    private readonly opts: { readonly listMs?: number; readonly signInMs?: number } = {},
  ) {}

  /** Your Codex servers as seen from `cwd` (yours, its project's, your plugins'), with how each is now. */
  async list(cwd: string): Promise<McpServerRow[]> {
    return (await this.setups(cwd)).map((s) => s.row);
  }

  /** The same, with each one's tools (their size with description and schema) and what it connects to (the report on used capabilities). */
  async setups(cwd: string): Promise<ServerSetup[]> {
    const conn = await this.connect(cwd);
    try {
      const config = await conn.rpc.request<ConfigRead>('config/read', { cwd }, WRITE_MS).catch((): ConfigRead => ({}));
      const statuses: CodexMcpStatus[] = [];
      let cursor: string | null | undefined;
      do {
        const page = await conn.rpc.request<{ data: CodexMcpStatus[]; nextCursor?: string | null }>('mcpServerStatus/list', { detail: 'toolsAndAuthOnly', ...(cursor ? { cursor } : {}) }, this.opts.listMs ?? LIST_MS);
        statuses.push(...page.data);
        cursor = page.nextCursor;
      } while (cursor);
      const servers = config.config?.mcp_servers ?? {};
      const setup = (st: CodexMcpStatus): ServerSetup => {
        const entry = servers[st.name];
        const info = st.serverInfo?.description?.length;
        const origin = originOf(config, st.name);
        return {
          row: toCodexRow(st, entry, origin),
          tools: Object.entries(st.tools ?? {}).map(([name, tool]) => ({ name, chars: toolSize(tool) })),
          ...(info ? { instructions: info } : {}),
          ...(entry?.url ? { same: entry.url } : entry?.command ? { same: JSON.stringify([entry.command, entry.args, entry.env]) } : {}),
          ...(origin.project ? { project: origin.project } : {}),
        };
      };
      const rows = statuses.map(setup);
      // One turned off that Codex left out of its list still shows, to turn back on.
      for (const name of Object.keys(servers)) if (!statuses.some((st) => st.name === name)) rows.push(setup({ name }));
      return rows.sort((a, b) => a.row.label.localeCompare(b.row.label));
    } finally {
      await conn.proc.kill();
    }
  }

  /**
   * Each server of your config.toml, whole, for Beluga's own connections. It can hold keys: never leaves
   * the daemon. One that the project of `cwd` sets, or changes in any way, comes without what it runs:
   * friends may write to that file, as to its .mcp.json (claude/owner-mcp.ts).
   */
  async entries(cwd: string): Promise<CodexServerEntry[]> {
    const conn = await this.connect(cwd);
    try {
      const config = await conn.rpc.request<ConfigRead>('config/read', { cwd, includeLayers: true }, WRITE_MS);
      return Object.entries(config.config?.mcp_servers ?? {}).map(([name, entry]) => {
        const folder = projectOf(config, name, cwd);
        return folder === undefined ? { name, config: { ...entry } } : { name, config: {}, project: path.dirname(folder) };
      });
    } finally {
      await conn.proc.kill();
    }
  }

  /** Start signing in to one: the page for your browser. Codex waits for it to come back (see signedIn). */
  async signIn(cwd: string, name: string): Promise<McpSignIn> {
    await this.drop(name);
    let conn: CodexConnection;
    try {
      conn = await this.connect(cwd);
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
    const waitMs = this.opts.signInMs ?? SIGN_IN_MS;
    // Listen before asking: the completion can't come before the page, but never miss it.
    let finish!: (ok: boolean) => void;
    const done = new Promise<boolean>((resolve) => (finish = resolve));
    let loginId: string | undefined;
    const off = conn.rpc.onNotification((method, params) => {
      if (method !== 'mcpServer/oauthLogin/completed' || params.name !== name) return;
      if (loginId && params.loginId && params.loginId !== loginId) return;
      finish(params.success === true);
    });
    try {
      const res = await conn.rpc.request<{ authorizationUrl?: string; loginId?: string }>('mcpServer/oauth/login', { name, timeoutSecs: Math.round(waitMs / 1000) }, WRITE_MS);
      if (!res?.authorizationUrl) throw new Error('Codex didn’t give a page to sign in on.');
      loginId = res.loginId;
      const timer = setTimeout(() => finish(false), waitMs);
      timer.unref();
      void conn.rpc.closed.then(() => finish(false));
      const settled = done.finally(() => {
        clearTimeout(timer);
        off();
        void conn.proc.kill();
        if (this.signIns.get(name)?.conn === conn) this.signIns.delete(name);
      });
      this.signIns.set(name, { conn, done: settled });
      return { url: res.authorizationUrl };
    } catch (err) {
      off();
      await conn.proc.kill();
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Waits for a sign-in started with signIn: true once Codex says it's done, false when it failed or gave up; undefined when none is waiting. */
  signedIn(name: string): Promise<boolean | undefined> {
    return this.signIns.get(name)?.done ?? Promise.resolve(undefined);
  }

  /** A sign-in started with signIn is waiting for the browser now. */
  signingIn(name: string): boolean {
    return this.signIns.has(name);
  }

  /** Turn one of your servers on or off in the config.toml it's set in (yours, or its project's). */
  async setEnabled(cwd: string, name: string, enabled: boolean): Promise<McpTurned> {
    if (!SAFE_NAME.test(name)) return { error: `Codex can’t change ${name} from here. Edit ~/.codex/config.toml instead.` };
    let conn: CodexConnection;
    try {
      conn = await this.connect(cwd);
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
    try {
      const config = await conn.rpc.request<ConfigRead>('config/read', { cwd }, WRITE_MS);
      if (!config.config?.mcp_servers?.[name]) return { error: `${name} isn’t in your Codex settings (a plugin’s server is turned off with its plugin).` };
      const origin = originOf(config, name);
      const filePath = origin.project ? path.join(origin.project, 'config.toml') : origin.file;
      await conn.rpc.request('config/value/write', { keyPath: `mcp_servers.${name}.enabled`, value: enabled, mergeStrategy: 'upsert', ...(filePath ? { filePath } : {}) }, WRITE_MS);
      return { ok: true };
    } catch (err) {
      return { error: `Codex couldn’t save it: ${err instanceof Error ? err.message : String(err)}` };
    } finally {
      await conn.proc.kill();
    }
  }

  /** Stop every sign-in still waiting (the daemon is going away). */
  close(): void {
    for (const name of [...this.signIns.keys()]) void this.drop(name);
  }

  private async drop(name: string): Promise<void> {
    const was = this.signIns.get(name);
    this.signIns.delete(name);
    await was?.conn.proc.kill();
  }
}

/** Characters of a tool as its server declares it: its description and input schema. */
function toolSize(tool: unknown): number {
  const t = (tool ?? {}) as { readonly description?: unknown; readonly inputSchema?: unknown };
  return (typeof t.description === 'string' ? t.description.length : 0) + (t.inputSchema ? JSON.stringify(t.inputSchema).length : 0);
}

/** Where a server is set: your config.toml (`file`), a project's `.codex` folder (`project`), or neither (a plugin's). */
function originOf(config: ConfigRead, name: string): { readonly file?: string; readonly project?: string } {
  const prefix = `mcp_servers.${name}.`;
  const key = Object.keys(config.origins ?? {}).find((k) => k.startsWith(prefix));
  const src = key ? config.origins?.[key]?.name : undefined;
  if (src?.type === 'project' && src.dotCodexFolder) return { project: src.dotCodexFolder };
  if (src?.type === 'user' && src.file) return { file: src.file };
  return {};
}

/** The project's `.codex` folder that has any say in a server. Its layers too: an emptied list has no origin. One whose file Codex doesn't name counts as the project's. */
function projectOf(config: ConfigRead, name: string, cwd: string): string | undefined {
  const origins = Object.entries(config.origins ?? {}).filter(([key]) => key === `mcp_servers.${name}` || key.startsWith(`mcp_servers.${name}.`));
  const layers = (config.layers ?? []).filter((l) => !l.disabledReason && l.config?.mcp_servers && Object.hasOwn(l.config.mcp_servers, name));
  const from = [...origins.map(([, o]) => o?.name), ...layers.map((l) => l.name)].filter((n) => n?.type);
  const project = from.find((n) => n?.type === 'project');
  return project || !from.length ? (project?.dotCodexFolder ?? path.join(cwd, '.codex')) : undefined;
}

/**
 * The servers of your config.toml that a run in this folder may turn off by name. Not one its project
 * sets or changes, as Beluga's copy isn't that one. Nor one with a dot in its name: an override for one
 * thread can't write it. None when Codex can't say.
 */
export async function yoursHere(rpc: CodexConnection['rpc'], cwd: string): Promise<ReadonlySet<string>> {
  const config = await rpc.request<ConfigRead>('config/read', { cwd, includeLayers: true }, WRITE_MS).catch((): ConfigRead => ({}));
  return new Set(Object.keys(config.config?.mcp_servers ?? {}).filter((name) => SAFE_NAME.test(name) && projectOf(config, name, cwd) === undefined));
}

/** Codex's error, without its Rust transport types: "MCP startup failed: …, when send initialize request". */
export function shortMcpError(error: string): string {
  const plain = error
    .replace(/Transport \[[^\]]*\] /g, '')
    .replace(/^MCP startup failed: /, '')
    .replace(/, when send initialize request.*$/s, '')
    .replace(/Send message error error: /g, '')
    .trim();
  return plain.length > 160 ? `${plain.slice(0, 157)}…` : plain;
}

/** A row for Settings, from Codex's status and its config entry. */
export function toCodexRow(st: CodexMcpStatus, entry: ConfigEntry | undefined, origin: { readonly file?: string; readonly project?: string } = {}): McpServerRow {
  const plugin = st.pluginId ? st.pluginId.split('@')[0] : undefined;
  const from: McpServerRow['from'] = plugin ? 'plugin' : origin.project ? 'project' : 'user';
  const where = plugin ?? (origin.project ? path.basename(path.dirname(origin.project)) : undefined);
  const web = Boolean(st.httpOrigin ?? entry?.url);
  const tools = st.tools ? Object.keys(st.tools).length : undefined;
  const status: McpServerRow['status'] =
    entry?.enabled === false || st.runtimeStatus === 'disabled'
      ? 'disabled'
      : st.authStatus === 'notLoggedIn' || st.runtimeStatus === 'authenticationRequired'
        ? 'needs-auth'
        : st.toolsError || st.runtimeStatus === 'failed' || st.runtimeStatus === 'cancelled'
          ? 'failed'
          : st.runtimeStatus === 'starting' || st.runtimeStatus === 'notStarted'
            ? 'pending'
            : 'connected';
  return {
    name: st.name,
    label: st.name,
    from,
    ...(where ? { where } : {}),
    status,
    ...(status === 'failed' && st.toolsError ? { error: shortMcpError(st.toolsError) } : {}),
    canSignIn: status === 'needs-auth' && web,
    ...(tools !== undefined && status === 'connected' ? { tools } : {}),
    ...(entry && SAFE_NAME.test(st.name) ? { canTurnOff: true } : {}),
  };
}
