/**
 * Your MCP servers as Settings › Claude lists them (agent/mcp-connect.ts): where each comes
 * from, whether your Claude can reach it, and whether you can sign in to it from here.
 * Browser-safe: no imports.
 */
export interface McpServerRow {
  /** Claude Code's name for it (`plugin:figma:figma`): what signing in asks for. */
  readonly name: string;
  /** The name to show (`figma`). */
  readonly label: string;
  /** 'computer': only another computer of yours has it set up, and Beluga brings it here. */
  readonly from: 'user' | 'project' | 'plugin' | 'claude.ai' | 'computer';
  /** from 'plugin': its plugin; from 'project': the project's folder name; from 'computer': that computer. */
  readonly where?: string;
  readonly status: 'connected' | 'needs-auth' | 'failed' | 'pending' | 'disabled';
  /** Why it failed, in Claude Code's words. */
  readonly error?: string;
  /** Needs a sign-in Beluga can start, or may (connected, but it listed no tools) (a web server; claude.ai's own are signed in on claude.ai). */
  readonly canSignIn: boolean;
  /** Connected with a sign-in that can be made again, with another account. Claude Code doesn't say whether a web server has one: a server without says so when asked. */
  readonly canSignInAgain?: boolean;
  /** How many tools it offers, when its agent says (Codex does). */
  readonly tools?: number;
  /** It goes through Beluga in your own runs. `account`: Beluga's sign-in. `resting`: Beluga can't reach it now, so the agent uses its own copy. */
  readonly beluga?: { readonly account?: { readonly id: string; readonly name: string }; readonly resting?: boolean };
  /** The agent is connected by itself, and you could sign in through Beluga in its place: once for all your agents and computers. */
  readonly canShare?: boolean;
  /** Can be turned on and off from here (Codex: written to its config.toml, BLG-518). */
  readonly canTurnOff?: boolean;
}

/** Turning a server on or off: done, or why not. */
export type McpTurned = { readonly ok: true } | { readonly error: string };

/** Starting a sign-in: the page to open in your browser, or why it can't start. */
export type McpSignIn = { readonly url: string } | { readonly connected: true } | { readonly error: string };

/** Where claude.ai's own connectors are signed in to. */
export const CLAUDE_AI_CONNECTORS_URL = 'https://claude.ai/settings/connectors';
