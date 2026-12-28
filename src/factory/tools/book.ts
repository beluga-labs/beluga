import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { readJson, writeJson } from '../../net/mesh/files.js';
import { ToolAdd, ToolConfig, ToolId, ToolName } from '../../shared/factory-tools.js';
import { withLockNow } from '../../capabilities/adapters/file-lock.js';
import { type HomeOwner, type MemberHomes } from '../member-home.js';

/**
 * The tools of each owner on a factory (a member's, and its own), in their home (member-home.ts):
 * tools.json says which and how each is set up, tool-secrets.json holds the values and sign-ins,
 * read only where a run or a sign-in needs one. Each is written whole, readable by the login only.
 */

const Saved = z.object({ id: ToolId, name: ToolName, label: z.string().max(80), config: ToolConfig, on: z.boolean(), forAll: z.boolean().optional() });
export type SavedTool = z.infer<typeof Saved>;

/** What the SDK gives to keep of a sign-in, unchanged: it says which server each part came from. */
const SignIn = z.object({ client: z.record(z.string(), z.unknown()), tokens: z.object({ access_token: z.string() }).passthrough(), discovery: z.unknown().optional(), redirect: z.string(), at: z.number() });
export type ToolSignInKept = z.infer<typeof SignIn>;
const Secret = z.object({ values: z.record(z.string(), z.string()).default({}), signIn: SignIn.optional().catch(undefined) });
export type ToolSecret = z.infer<typeof Secret>;

const MAX_TOOLS = 60;
const EDIT_WAIT_MS = 5_000;
/** Beluga's own servers, Claude in Chrome's, and what names a plugin's or a connector's. */
const RESERVED = /^(beluga|claude-in-chrome$|claude_ai|plugin)/i;

const each = <T>(raw: unknown, one: z.ZodType<T>): T[] => (Array.isArray(raw) ? raw : []).flatMap((x) => ((r) => (r.success ? [r.data] : []))(one.safeParse(x)));

export class ToolsBook {
  constructor(private readonly homes: MemberHomes) {}

  list(owner: HomeOwner): SavedTool[] {
    return each((readJson(this.homes.of(owner).tools) as { tools?: unknown } | undefined)?.tools, Saved);
  }

  need(owner: HomeOwner, id: string): SavedTool {
    const tool = this.list(owner).find((t) => t.id === id);
    if (!tool) throw new Error('That tool isn’t there any more.');
    return tool;
  }

  add(owner: HomeOwner, raw: ToolAdd): SavedTool {
    const add = ToolAdd.parse(raw);
    const had = this.list(owner);
    if (RESERVED.test(add.name)) throw new Error(`“${add.name}” is a name Beluga uses itself. Give it another one.`);
    if (had.some((t) => t.name.toLowerCase() === add.name.toLowerCase())) throw new Error(`There is a tool called ${add.name} already.`);
    if (had.length >= MAX_TOOLS) throw new Error(`${MAX_TOOLS} tools at most.`);
    const tool: SavedTool = { id: `tool-${randomBytes(6).toString('hex')}`, name: add.name, label: add.label, config: add.config, on: true };
    this.save(owner, [...had, tool]);
    return tool;
  }

  change(owner: HomeOwner, id: string, patch: Partial<Pick<SavedTool, 'on' | 'forAll'>>): void {
    this.need(owner, id);
    this.save(owner, this.list(owner).map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }

  /** Its secrets first: a tool that is gone never leaves a sign-in behind. */
  remove(owner: HomeOwner, id: string): void {
    this.setSecret(owner, id, undefined);
    this.save(owner, this.list(owner).filter((t) => t.id !== id));
  }

  secret(owner: HomeOwner, id: string): ToolSecret {
    return this.secrets(owner)[id] ?? { values: {} };
  }

  setSecret(owner: HomeOwner, id: string, secret: ToolSecret | undefined): void {
    this.editSecret(owner, id, () => secret);
  }

  /** The lock of one sign-in: whoever has it may spend its refresh token. */
  lockOf(owner: HomeOwner, id: string): string {
    return `${this.homes.of(owner).secrets}.${id}.lock`;
  }

  /** Made on what the file holds by then: another Beluga on this computer may write there too. */
  private editSecret(owner: HomeOwner, id: string, change: (had: ToolSecret) => ToolSecret | undefined): void {
    const file = this.homes.of(owner).secrets;
    withLockNow(`${file}.lock`, EDIT_WAIT_MS, () => {
      const { [id]: had = { values: {} }, ...rest } = this.secrets(owner);
      const secret = change(had);
      writeJson(file, { v: 1, tools: secret ? { ...rest, [id]: secret } : rest });
    });
  }

  setValue(owner: HomeOwner, id: string, name: string, value: string): void {
    const tool = this.need(owner, id);
    if (!valuesOf(tool).includes(name)) throw new Error(`${tool.label} doesn’t ask for ${name}.`);
    if (tool.config.kind === 'web' && /[\r\n]/.test(value)) throw new Error('A header’s value is one line.');
    this.editSecret(owner, id, (had) => {
      const { [name]: _was, ...rest } = had.values;
      return { ...had, values: value ? { ...rest, [name]: value } : rest };
    });
  }

  setSignIn(owner: HomeOwner, id: string, signIn: ToolSignInKept | undefined): void {
    this.editSecret(owner, id, ({ signIn: _was, ...rest }) => ({ ...rest, ...(signIn ? { signIn } : {}) }));
  }

  /** The values it needs that aren't set. */
  missing(owner: HomeOwner, tool: SavedTool): string[] {
    const { values } = this.secret(owner, tool.id);
    return valuesOf(tool).filter((n) => !values[n]);
  }

  private secrets(owner: HomeOwner): Readonly<Record<string, ToolSecret>> {
    const raw = (readJson(this.homes.of(owner).secrets) as { tools?: unknown } | undefined)?.tools;
    return Object.fromEntries(Object.entries(raw && typeof raw === 'object' ? raw : {}).flatMap(([id, s]) => ((r) => (r.success ? [[id, r.data]] : []))(Secret.safeParse(s))));
  }

  private save(owner: HomeOwner, tools: readonly SavedTool[]): void {
    writeJson(this.homes.of(owner).tools, { v: 1, tools });
  }
}

/** The names of the values a tool needs: its headers, or its program's variables. */
export const valuesOf = (tool: Pick<SavedTool, 'config'>): readonly string[] => (tool.config.kind === 'web' ? tool.config.headers : tool.config.env);
