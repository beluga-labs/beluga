import type { McpServer, Reach } from './domain/server.js';
import { type OpenLink, ServerError } from './ports/server-link.js';

/** Made-up servers for the demo's own connections (screenshots, e2e). None of them is reached. */

/** The address of every made-up web server: nothing answers there, and nothing is asked. */
const NOWHERE = 'https://demo.invalid/';
const web = (name: string): Reach => ({ kind: 'http', url: `${NOWHERE}${name}`, headers: {} });
const local = (name: string): Reach => ({ kind: 'stdio', command: `demo-${name}`, args: [], env: {}, inherits: 'few' });
const of = (runtime: McpServer['runtime'], name: string, reach: Reach, extra: Partial<McpServer> = {}): McpServer => ({ runtime, name, label: name, from: 'user', except: [], reach, ...extra });

export const DEMO_SERVERS: readonly McpServer[] = [
  of('claude', 'plugin:context7:context7', web('context7'), { label: 'context7', from: 'plugin', where: 'context7' }),
  of('codex', 'context7', web('context7')),
  of('claude', 'linear', web('linear')),
  of('codex', 'linear', web('linear'), { except: ['delete_issue'] }),
  of('codex', 'github', local('github')),
  of('claude', 'sentry', local('sentry')),
];

const TOOLS: Readonly<Record<string, readonly string[]>> = {
  context7: ['query-docs', 'resolve-library-id'],
  linear: ['list_issues', 'get_issue', 'save_issue', 'delete_issue'],
  github: ['search_code', 'create_issue', 'list_pull_requests'],
};

/** Opens the made-up ones here, and leaves the others to `real`. */
export function demoLinks(real: OpenLink): OpenLink {
  return async (server, events, signal) => {
    const { reach } = server;
    const made = (reach.kind === 'stdio' && reach.command.startsWith('demo-')) || ((reach.kind === 'http' || reach.kind === 'sse') && reach.url.startsWith(NOWHERE));
    if (!made) return real(server, events, signal);
    const tools = TOOLS[server.label];
    if (!tools) throw new ServerError('failed', 'Its program wasn’t found on this computer.');
    return { tools: async () => tools.map((name) => ({ name, description: name })), call: async () => ({ content: [{ type: 'text', text: 'Only a demo.' }] }), close: async () => undefined, kill: () => undefined };
  };
}

/** What the demo's agents get from their own copies: one tool more in Codex's github, so that one stays there. */
export function demoOwnTools(runtime: McpServer['runtime'], names: readonly string[]): Readonly<Record<string, ReadonlyArray<{ readonly name: string }>>> {
  return Object.fromEntries(names.map((name) => [name, [...(TOOLS[name.split(':').at(-1)!] ?? []), ...(runtime === 'codex' && name === 'github' ? ['merge_pull_request'] : [])].map((tool) => ({ name: tool }))]));
}
