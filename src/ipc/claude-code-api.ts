import { z } from 'zod';

/**
 * Claude Code sessions running outside Beluga (see api.ts): their recent steps, for a screen
 * showing one live. The list itself is in the shared state (`claudeCode.sessions`). Read-only.
 * Browser-safe: zod only.
 */

const sessionId = z.string().regex(/^[0-9a-f-]{8,64}$/i);
const agentId = z.string().regex(/^[\w-]{1,64}$/);
const seq = z.number().int().min(0);
/** A full path: "/…" on a Mac and Linux, "C:\…", "C:/…" or "\\server\…" on Windows. */
const filePath = z
  .string()
  .min(2)
  .max(4096)
  .refine((p) => (p.startsWith('/') || /^[A-Za-z]:[\\/]|^\\\\/.test(p)) && !p.includes('\0'), 'a full path');
const mcpName = z.string().min(1).max(200);
/** Whose MCP servers (BLG-518): a runtime's id ('claude', 'codex'); unset: your agent's. */
const mcpRuntime = z.string().regex(/^[a-z][\w-]{0,31}$/).optional();
const Page = z.object({ before: seq.optional(), after: seq.optional(), limit: z.number().int().min(1).max(200).optional() }).strict();

export const CLAUDE_CODE_API = {
  // A session's steps (or one of its agents'): the newest, or before/after a step → { steps, more, missing? }.
  'claudeCode.steps': { args: z.tuple([sessionId, agentId.optional(), Page.optional()]) },
  // One step with its details (input and output, or thinking) → a StepRecord, or undefined once it's no longer kept.
  'claudeCode.step': { args: z.tuple([sessionId, agentId.optional(), seq]) },
  // Find a sub-agent by its id however old (its worktree is open, say) and keep it watched a while → its session's id, or undefined.
  'claudeCode.findAgent': { args: z.tuple([agentId]) },
  // What a sub-agent made or looked at (screenshots, logs, test output) still on disk → { outputs, scratch?, missing? }.
  'claudeCode.outputs': { args: z.tuple([sessionId, agentId]) },
  // One of them, to show it (only a file that agent made or looked at) → its contents, or undefined.
  'claudeCode.output': { args: z.tuple([sessionId, agentId, filePath]) },
  // The end of a background command's output (the session's, or one of its agents') → { text, size, file, mtime, truncated? }, or undefined.
  'claudeCode.taskOutput': { args: z.tuple([sessionId, agentId.optional(), agentId]) },
  // List a conversation's skills and custom commands. For a draft, use the optional folder → ClaudeSkill[].
  'claudeCode.skills': { args: z.tuple([z.string().min(1).max(200), z.string().min(1).max(4096).optional()]) },
  // Your MCP servers (yours, your projects', your plugins', claude.ai's) and how each is now, for your agent or the runtime named → McpServerRow[].
  'claudeCode.mcpServers': { args: z.tuple([mcpRuntime]) },
  // Start signing in to one (its agent's name for it) → McpSignIn: the page for your browser, or why not. `true`: again, to a row with canSignInAgain.
  'claudeCode.mcpSignIn': { args: z.tuple([mcpName, mcpRuntime, z.boolean().optional()]) },
  // Wait for that sign-in to finish → true once connected, false when it gave up, undefined when none is waiting.
  'claudeCode.mcpSignedIn': { args: z.tuple([mcpName, mcpRuntime]) },
  // Turn one on or off where its agent keeps it (Codex: ~/.codex/config.toml; a row with canTurnOff) → McpTurned.
  'claudeCode.mcpSetEnabled': { args: z.tuple([mcpName, z.boolean(), mcpRuntime]) },
} as const;
