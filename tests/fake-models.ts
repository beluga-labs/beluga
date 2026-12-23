import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** Models that make the calls a test gives them, one a turn, then say "done": what stands behind a real Claude Code or Codex. */

export interface ScriptedCall {
  /** Empty: one of the agent's own tools. */
  readonly server: string;
  readonly tool: string;
  readonly args: Record<string, unknown>;
}

export interface FakeModel {
  readonly url: string;
  /** The whole of each request that had tools, in order. */
  readonly requests: Array<Record<string, unknown>>;
  close(): void;
}

type Say = (event: string, data: Record<string, unknown>) => void;

async function serve(isOurs: (url: string) => boolean, answer: (body: Record<string, unknown>, say: Say) => void): Promise<FakeModel> {
  const requests: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    let text = '';
    req.on('data', (c) => (text += c));
    req.on('end', () => {
      if (req.method !== 'POST' || !isOurs(req.url ?? '')) return void res.writeHead(404).end('{}');
      const body = JSON.parse(text) as Record<string, unknown>;
      if ((body.tools as unknown[] | undefined)?.length) requests.push(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      answer(body, (type, data) => void res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`));
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, close: () => (server.closeAllConnections(), void server.close()) };
}

const plain = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, '_');

/** For Claude Code (`ANTHROPIC_BASE_URL`). */
export function claudeModel(calls: readonly ScriptedCall[]): Promise<FakeModel> {
  let n = 0;
  return serve((url) => url.includes('/v1/messages') && !url.includes('count_tokens'), (body, say) => {
    const call = (body.tools as unknown[] | undefined)?.length ? calls[n] : undefined;
    const id = `toolu_${n}`;
    if (call) n++;
    say('message_start', { message: { id: `m${n}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    say('content_block_start', { index: 0, content_block: call ? { type: 'tool_use', id, name: call.server ? `mcp__${plain(call.server)}__${call.tool}` : call.tool, input: {} } : { type: 'text', text: '' } });
    say('content_block_delta', { index: 0, delta: call ? { type: 'input_json_delta', partial_json: JSON.stringify(call.args) } : { type: 'text_delta', text: 'done' } });
    say('content_block_stop', { index: 0 });
    say('message_delta', { delta: { stop_reason: call ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 1 } });
    say('message_stop', {});
  });
}

/** For Codex (a `model_providers` entry with `wire_api = "responses"`). */
export function codexModel(calls: readonly ScriptedCall[]): Promise<FakeModel> {
  let n = 0;
  return serve((url) => url.includes('/responses'), (_body, say) => {
    const call = calls[n];
    const id = `r${n++}`;
    say('response.created', { response: { id } });
    const item = call ? { type: 'function_call', id: `f${id}`, call_id: `call_${id}`, ...(call.server ? { namespace: `mcp__${call.server}` } : {}), name: call.tool, arguments: JSON.stringify(call.args) } : { type: 'message', id: `m${id}`, role: 'assistant', content: [{ type: 'output_text', text: 'done' }] };
    say('response.output_item.done', { output_index: 0, item });
    say('response.completed', { response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
  });
}
