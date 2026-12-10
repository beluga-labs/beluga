import http from 'node:http';
import type { AddressInfo } from 'node:net';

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
