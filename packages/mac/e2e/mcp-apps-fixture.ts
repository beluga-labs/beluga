import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { type StepRecord, summaryOf } from '../../../src/shared/steps.js';

/**
 * A chat whose steps carry MCP Apps. The demo's Claude calls no MCP server, so a chat's log, its
 * steps and `apps.get` are answered here, on the way to the window, and the apps' page comes from
 * a host of its own (another origin, as the daemon's app host is).
 */

/** The page every app draws: it speaks the bridge (ui/initialize, its size, its result) and, as real ones do, sets a color scheme. */
export const APP_PAGE = `<!doctype html><html><head><style>body{margin:0;font:13px system-ui;background:#eef3fb;color:#1b2b44}main{height:240px;padding:12px;box-sizing:border-box}</style></head><body>
<main><b>Queue depth</b><p id="result">waiting</p><input aria-label="Note"><button id="full">Full Screen</button></main>
<script>
const meta = document.createElement('meta'); meta.name = 'color-scheme'; meta.content = 'light dark'; document.head.append(meta);
const post = (m) => parent.postMessage({ jsonrpc: '2.0', ...m }, '*');
addEventListener('message', ({ data }) => {
  if (data.id === 1) { post({ method: 'ui/notifications/initialized' }); post({ method: 'ui/notifications/size-changed', params: { height: 240 } }); }
  if (data.method === 'ui/notifications/tool-result') document.getElementById('result').textContent = 'depth ' + (data.params.structuredContent?.depth ?? 'unknown');
});
document.getElementById('full').onclick = () => post({ id: 2, method: 'ui/request-display-mode', params: { mode: 'fullscreen' } });
post({ id: 1, method: 'ui/initialize', params: {} });
</script></body></html>`;

/** The app host: one page for every app → its address, and how to stop it. */
export async function startAppHost(html = APP_PAGE): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}

/** An app's step: with structured content, or with its text alone. */
export function appStep(i: number, withData: boolean): StepRecord {
  return {
    id: `app-${i}`,
    kind: 'tool',
    tool: withData ? 'mcp__metrics__show_chart' : 'mcp__metrics__run_code',
    title: withData ? 'show_chart' : 'run_code',
    status: 'done',
    startedAt: i,
    output: `depth ${i}`,
    app: { server: 'metrics', tool: withData ? 'show_chart' : 'run_code', resourceUri: 'ui://metrics/chart', ...(withData ? { structuredContent: { depth: i } } : {}) },
  };
}

interface Snapshot {
  readonly selfId: string;
  readonly log: readonly unknown[];
  readonly projects: ReadonlyArray<{ readonly workspaces: ReadonlyArray<{ readonly id: string; readonly name: string }> }>;
}

interface Frame {
  readonly t?: string;
  readonly id?: string;
  readonly method?: string;
  readonly args?: readonly unknown[];
  readonly snapshot?: Snapshot;
  readonly action?: { readonly type: string; readonly channel?: string; readonly items?: readonly unknown[] };
}

/**
 * Puts `turns` (each turn's steps) in the chat of the worktree `name`, from the next page load.
 * → the steps `apps.get` was asked for, in order.
 */
export async function chatWithApps(page: Page, name: string, turns: ReadonlyArray<readonly StepRecord[]>, appUrl: string): Promise<{ readonly asked: string[] }> {
  const asked: string[] = [];
  const cards = new Map(turns.map((steps, i) => [`apps-card-${i}`, steps]));
  const answer = (frame: Frame): unknown => {
    const steps = cards.get(String(frame.args?.[1]));
    if (!steps) return undefined;
    if (frame.method === 'agent.steps') return frame.args?.[2] === 1 ? { steps: [], version: 1, unchanged: true } : { steps: steps.map(summaryOf), version: 1 };
    const step = steps.find((x) => x.id === frame.args?.[2]);
    if (frame.method !== 'apps.get' || !step) return undefined;
    asked.push(step.id);
    return { ok: true, url: appUrl, ...step.app, input: {}, result: { text: step.output, structuredContent: step.app?.structuredContent } };
  };
  await page.routeWebSocket(/.*/, (ws) => {
    const server = ws.connectToServer();
    let chat: { channel: string; items: readonly unknown[] } | undefined;
    ws.onMessage((message) => {
      const frame = parse(message);
      const value = frame?.t === 'call' ? answer(frame) : undefined;
      if (value) ws.send(JSON.stringify({ t: 'result', id: frame!.id, ok: true, value }));
      else server.send(message);
    });
    server.onMessage((message) => {
      const { snapshot, action, ...frame } = parse(message) ?? {};
      if (snapshot) {
        const channel = `ws:${snapshot.projects.flatMap((p) => p.workspaces).find((w) => w.name === name)!.id}`;
        chat = { channel, items: turnsAsLog(turns, channel, snapshot.selfId) };
        return ws.send(JSON.stringify({ ...frame, snapshot: { ...snapshot, log: [...snapshot.log, ...chat.items] } }));
      }
      // Opened, the chat's own history takes the place of its log.
      if (chat && action?.type === 'history' && action.channel === chat.channel) return ws.send(JSON.stringify({ ...frame, action: { ...action, items: [...action.items!, ...chat.items] } }));
      ws.send(message);
    });
  });
  return { asked };
}

/** Each turn as the chat keeps it: what you asked, and your Claude's finished card. */
function turnsAsLog(turns: ReadonlyArray<readonly StepRecord[]>, channel: string, selfId: string): readonly unknown[] {
  const from = Date.now() - 3_600_000;
  return turns.flatMap((steps, i) => {
    const ts = from + i * 60_000;
    return [
      { id: `apps-ask-${i}`, type: 'chat', channel, from: selfId, fromName: 'You', text: `How deep are the queues? (${i + 1})`, ts },
      {
        id: `apps-card-${i}`,
        type: 'agent',
        channel,
        requestId: `apps-request-${i}`,
        owner: selfId,
        ownerName: 'You',
        requester: selfId,
        requesterName: 'You',
        status: 'done',
        text: `I looked at ${steps.length} queues.`,
        steps: steps.map((x) => `${x.tool} `),
        subagents: [],
        ts: ts + 1_000,
        endTs: ts + 30_000,
      },
    ];
  });
}

function parse(message: string | Buffer): Frame | undefined {
  return typeof message === 'string' && message.startsWith('{') ? (JSON.parse(message) as Frame) : undefined;
}
