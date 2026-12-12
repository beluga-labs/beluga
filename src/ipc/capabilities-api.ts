import { z } from 'zod';
import { REPORT_DAYS } from '../shared/capabilities.js';

const Id = z.string().min(1).max(64);

/** What your MCP servers, tools and skills cost and how often they ran (the Usage tab; src/capabilities). Browser-safe: zod only. */
export const CAPABILITIES_API = {
  // Uses over the last `days`, context estimates and what to turn off → CapabilityReport. `fresh`: ask your agents again what they have.
  'capabilities.report': { args: z.tuple([z.object({ days: z.union([z.literal(REPORT_DAYS[0]), z.literal(REPORT_DAYS[1]), z.literal(REPORT_DAYS[2])]), fresh: z.boolean().optional() }).strict()]) },
  // ---- Beluga's own connections to your MCP servers (Settings › Experimental; src/capabilities/own-connections.ts)
  // Each server once, with how it is → ConnectionsView. Connects to those not known yet. `fresh`: look at your agents' settings and try each again.
  'capabilities.connections': { args: z.tuple([z.object({ fresh: z.boolean().optional() }).strict()]) },
  // Sign in to the server of that row → McpSignIn: the page for your browser. `account`: that one again; unset: another account.
  'capabilities.signIn': { args: z.tuple([z.object({ id: Id, account: Id.optional() }).strict()]) },
  'capabilities.cancelSignIn': { args: z.tuple([z.object({ id: Id }).strict()]) },
  'capabilities.renameAccount': { args: z.tuple([z.object({ account: Id, name: z.string().trim().min(1).max(60) }).strict()]) },
  // Forget one account of Beluga's, and its tokens.
  'capabilities.removeAccount': { args: z.tuple([z.object({ account: Id }).strict()]) },
  // Forget every one, with the experiment on or off.
  'capabilities.removeSignIns': { args: z.tuple([]) },
  // ---- The silent comparison (src/capabilities/comparison.ts)
  // How well each ranking method would have found what your agents used, and the local models it can also compare → ComparisonView.
  'capabilities.comparison': { args: z.tuple([]) },
  // Compare with this local model too ("<endpoint>/<model>", tried once first), or with none (null) → {error?}.
  'capabilities.pickDecisionModel': { args: z.tuple([z.object({ model: z.string().min(3).max(64).nullable() }).strict()]) },
  // ---- Your agents find tools through Beluga's search (src/capabilities/switching.ts). Only a screen of yours may call these.
  // Where the switch is, what the bar misses, what it saves and what stays as it is → SearchSwitchView.
  'capabilities.searchSwitch': { args: z.tuple([]) },
  // Turn it on or off, from the next run on. `early`: you saw that the bar isn't met and want it anyway.
  'capabilities.setSearch': { args: z.tuple([z.object({ on: z.boolean(), early: z.boolean().optional() }).strict()]) },
  // One project with or without it (its folder).
  'capabilities.setProjectSearch': { args: z.tuple([z.object({ root: z.string().min(1).max(4096), on: z.boolean() }).strict()]) },
  // Yes or no to Beluga's proposal, from the bell or the phone.
  'capabilities.answerSearch': { args: z.tuple([z.object({ id: z.string().min(1).max(80), yes: z.boolean() }).strict()]) },
} as const;
