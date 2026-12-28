import { z } from 'zod';
import { SignInTarget } from './factory.js';

/**
 * Tools (MCP servers) on a factory: each member's own, and the factory's own, side by side as its
 * accounts are (docs/factory.md, Tools there). What goes over: a server's name and settings, and the
 * names of the values it needs. Never a token, and a value only on its way in. Browser-safe: zod only.
 */

const valueName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,99}$/);
export const ToolId = z.string().regex(/^tool-[0-9a-f]{12}$/);
export type ToolId = z.infer<typeof ToolId>;

/** Encrypted, or on the factory itself: a sign-in goes along with each request. */
const safeAddress = (url: string): boolean => /^https:\/\//i.test(url) || /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(url);

/** Credentials in an address or an argument never go along: `toolOffer` (factory/tools/offers.ts) leaves such a server out, or names the value. */
export const ToolConfig = z.discriminatedUnion('kind', [
  /** A web server (streamable HTTP). `headers`: the ones it needs, by name. */
  z.object({ kind: z.literal('web'), url: z.string().url().max(2_000).refine(safeAddress, 'Its address starts with https://'), headers: z.array(valueName).max(20).default([]) }).strict(),
  /** A program started there. `env`: the variables it needs, by name. */
  z.object({ kind: z.literal('program'), command: z.string().min(1).max(400), args: z.array(z.string().max(2_000)).max(60).default([]), env: z.array(valueName).max(40).default([]) }).strict(),
]);
export type ToolConfig = z.infer<typeof ToolConfig>;

/** The name an agent calls it by, as Claude Code allows it (mcp__<name>__<tool>). */
export const ToolName = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/)
  // Some agents name a tool `<server>_<tool>`: one that starts like Beluga's own would pass for it.
  .refine((n) => !/^(?:beluga|claude-in-chrome|mcp_)/i.test(n), 'That name is Beluga’s own: pick another one');

export const ToolAdd = z.object({ name: ToolName, label: z.string().trim().min(1).max(80), config: ToolConfig }).strict();
export type ToolAdd = z.infer<typeof ToolAdd>;

/** A server of this computer that could be used there too; `stays`: why it can't. */
export interface ToolOffer {
  readonly name: string;
  readonly label: string;
  readonly add?: ToolAdd;
  readonly stays?: string;
}

/** ready: work there uses it. sign-in: its web page waits for you. values: it needs `missing`. failed: `why`. off: turned off. */
export const TOOL_STATES = ['ready', 'sign-in', 'values', 'failed', 'off'] as const;
export const ToolRow = z.object({
  id: ToolId,
  name: z.string().max(60),
  label: z.string().max(80),
  kind: z.enum(['web', 'program']),
  state: z.enum(TOOL_STATES).catch('failed'),
  why: z.string().max(400).optional(),
  /** Values it needs that aren't set there, by name. */
  missing: z.array(z.string().max(100)).optional(),
  /** Signed in there (its Sign Out shows). */
  signedIn: z.boolean().optional(),
  /** One of the factory's own that an admin lets every member's work use too. */
  forAll: z.boolean().optional(),
});
export type ToolRow = z.infer<typeof ToolRow>;

export const FactoryTools = z.object({ v: z.literal(1), mine: z.array(ToolRow), factory: z.array(ToolRow) });
export type FactoryTools = z.infer<typeof FactoryTools>;

/** Where the sign-in page sends the browser back to: a door on the member's own computer. */
export const ToolRedirect = z.string().max(200).regex(/^http:\/\/127\.0\.0\.1:\d{2,5}\/beluga\/tool$/);
export const ToolBack = z
  .object({
    code: z.string().min(1).max(4_000),
    state: z.string().min(1).max(200),
    /** Who says it gave the code (RFC 9207); null: nobody said. Only for a factory that asks for it (ToolSignIn): an older one refuses it. */
    iss: z.string().max(2_000).nullable().optional(),
  })
  .strict();
/** `iss`: the factory checks who gave the answer. */
export type ToolSignIn = { readonly url: string; readonly iss?: true } | { readonly connected: true };

/** The factory's address of these methods. `target`: whose. The factory's own are its admins' to change. */
export const ToolTarget = SignInTarget;
/** `mcp__<server>__<tool>` → the server, as a tool's name has it. */
export const serverOfTool = (tool: string): string | undefined => /^mcp__(.+?)__/.exec(tool)?.[1];
