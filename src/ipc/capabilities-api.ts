import { z } from 'zod';

/** Beluga's own sign-ins to your MCP servers (src/capabilities). Signing in is claudeCode.mcpSignIn, as for every server. Browser-safe: zod only. */
export const CAPABILITIES_API = {
  // Sign out of that account's server, in every agent and on all your computers → whether there was one.
  'capabilities.signOut': { args: z.tuple([z.object({ account: z.string().min(1).max(64) }).strict()]) },
} as const;
