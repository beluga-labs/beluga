import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { adminClaudeSettings, ownClaudeSettings } from '../../../capabilities/adapters/claude-settings.js';
import { isRouting } from '../routing-env.js';

/**
 * A server on this computer in the model's place, for a Claude Code session that is only asked what
 * it has: it reads the tools of a request and refuses it. Nothing reaches Anthropic's models and
 * nothing is paid for.
 */

export interface SentTool {
  readonly name?: string;
  readonly description?: string;
  readonly input_schema?: Record<string, unknown>;
}

type Vars = Readonly<Record<string, string | undefined>>;

/** Who you are, and which model: the stand-in may hear those, and without a sign-in Claude Code doesn't say what it has. */
const STAYS = /^(CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_\w+|CLAUDE_SECURESTORAGE_\w+|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_\w*MODEL\w*)$/i;
const goesElsewhere = (name: string): boolean => isRouting('claude', name) && !STAYS.test(name);

/**
 * The variables and settings that send a session to the stand-in and nowhere else. A cloud (Bedrock,
 * Vertex, Foundry) or a gateway of yours, in the environment or in your settings.json, wins over
 * an address alone. Undefined: your administrator's settings name one, and no one can go over those.
 */
export function toStandIn(url: string, env: Vars, managed?: string): { readonly env: Record<string, string>; readonly settings: { readonly env: Record<string, string> } } | undefined {
  const names = (settings: ReadonlyArray<Readonly<Record<string, unknown>>>): string[] => settings.flatMap((s) => Object.keys((s.env ?? {}) as object)).filter(goesElsewhere);
  if (names(adminClaudeSettings(managed)).length) return undefined;
  return {
    env: { ...Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined && !goesElsewhere(e[0]))), ANTHROPIC_BASE_URL: url },
    settings: { env: { ...Object.fromEntries(names(ownClaudeSettings({ vars: env })).map((name) => [name, ''])), ANTHROPIC_BASE_URL: url } },
  };
}

export function modelStandIn(read: (tools: readonly SentTool[]) => void = () => undefined): { readonly url: Promise<string>; close(): void } {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { tools?: SentTool[] };
        if (Array.isArray(body.tools)) read(body.tools);
      } catch {
        // Not a request for the model.
      }
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Beluga only reads the tools.' } }));
    });
  });
  const url = new Promise<string>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
  return { url, close: () => (server.closeAllConnections(), void server.close()) };
}
