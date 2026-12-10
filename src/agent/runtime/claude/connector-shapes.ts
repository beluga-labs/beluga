import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { type McpServerStatus, query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { toolName } from '../../tool-kit.js';
import { normalizeServer } from '../../../mcp-apps/domain/tool-name.js';
import { claudeExecutable } from '../../claude-code.js';

/**
 * What each tool of your claude.ai connectors does and takes. Claude Code lists only their names
 * (`mcpServerStatus()`), and gives the rest to the model alone. So a session of its own sends one
 * message to a stand-in for the model: a server on this computer that reads the tools of the request
 * and refuses it. Nothing reaches Anthropic's models, nothing is paid for, and no file is written.
 */
export interface ToolShape {
  readonly description?: string;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
}
/** By the tool's full name (`mcp__claude_ai_Gmail__create_draft`). */
export type ToolShapes = ReadonlyMap<string, ToolShape>;
export type ReadShapes = (cwd: string, connected: (statuses: readonly McpServerStatus[]) => boolean) => Promise<ToolShapes>;

const WAIT_MS = 15_000;
const POLL_MS = 300;

export function connectorShapes(claudePath?: string): ReadShapes {
  return async (cwd, connected) => {
    const shapes = new Map<string, ToolShape>();
    const server = standIn((tools) => {
      for (const t of tools) if (t.name?.startsWith('mcp__')) shapes.set(t.name, { ...(t.description ? { description: t.description } : {}), ...(t.input_schema ? { inputSchema: t.input_schema } : {}) });
    });
    const url = await server.url;
    let say!: () => void;
    let end!: () => void;
    const said = new Promise<void>((resolve) => (say = resolve));
    const over = new Promise<void>((resolve) => (end = resolve));
    const words = (async function* (): AsyncGenerator<SDKUserMessage> {
      await said;
      yield { type: 'user', message: { role: 'user', content: 'List your tools.' }, parent_tool_use_id: null, session_id: '' } as SDKUserMessage;
      await over;
    })();
    const session = query({ prompt: words, options: { cwd, settingSources: [], mcpServers: {}, tools: [], persistSession: false, env: { ...process.env, ANTHROPIC_BASE_URL: url, ENABLE_TOOL_SEARCH: 'false' }, ...claudeExecutable(claudePath) } });
    const timer = setTimeout(() => session.close(), WAIT_MS);
    try {
      const until = Date.now() + WAIT_MS / 2;
      while (Date.now() < until && !connected(await session.mcpServerStatus())) await new Promise((r) => setTimeout(r, POLL_MS));
      say();
      for await (const msg of session) if (msg.type === 'result') break;
    } catch {
      // It was refused, as it has to be, or took too long: what was read by then counts.
    } finally {
      clearTimeout(timer);
      end();
      session.close();
      server.close();
    }
    return shapes;
  };
}

/** A tool's shape by its server and name, as Claude Code writes the name. */
export const shapeOf = (shapes: ToolShapes | undefined, server: string, tool: string): ToolShape | undefined => shapes?.get(toolName(normalizeServer(server), normalizeServer(tool)));

interface SentTool {
  readonly name?: string;
  readonly description?: string;
  readonly input_schema?: Record<string, unknown>;
}

function standIn(read: (tools: readonly SentTool[]) => void): { readonly url: Promise<string>; close(): void } {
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
