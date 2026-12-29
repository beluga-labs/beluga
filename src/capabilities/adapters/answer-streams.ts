import { setTimeout as sleep } from 'node:timers/promises';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { isJSONRPCErrorResponse, isJSONRPCRequest, isJSONRPCResultResponse, type RequestId } from '@modelcontextprotocol/sdk/types.js';
import { createParser, type EventSourceMessage } from 'eventsource-parser';

/**
 * Every request gets its answer, or word that none comes. The SDK's transports say nothing when a
 * stream ends before the answer that it was for, and whoever asked would wait without an end.
 */

export interface LostAnswers {
  /** No answer comes for this request. The server may have done what it asked. */
  readonly lost: (id: RequestId) => void;
  /** The one stream of the older HTTP+SSE ended, and the server's session with it. */
  readonly dropped: () => void;
}

/**
 * A stream that ended early is asked for again this often. One that brings a new event, or stays
 * open longer than STAYED_MS, counts from the start: a proxy ends silent streams, also of a
 * tool that still works.
 */
const TRIES = 2;
const STAYED_MS = 1_000;
/** Before the first try, where the server names no time of its own. The next one waits longer. */
const WAIT_MS = 1_000;
const WAIT_MAX_MS = 30_000;

/**
 * Streamable HTTP: each request has a response of its own. When its stream ends early the server may
 * have the rest, from the last event on (Last-Event-ID). It is asked for here, so that the SDK sees
 * one stream with no event ids, and nothing to resume by itself.
 */
export function watchRequests(base: FetchLike, { lost }: Pick<LostAnswers, 'lost'>): FetchLike {
  return async (url, init) => {
    const id = init?.method === 'POST' ? asks(init.body) : undefined;
    const res = await base(url, init);
    // Refused: the SDK says so itself.
    if (id === undefined || !res.ok) return res;
    if (isStream(res)) return streamed(res, whole(res, id, rest(base, url, init!, res), init?.signal ?? undefined, lost));
    const text = await res.text();
    if (![parsed(text)].flat().some((msg) => answers(msg) === id)) lost(id);
    return new Response(text || null, res);
  };
}

/** The older HTTP+SSE: one stream brings every answer. A new one is a new session, which knows nothing of what was asked. */
export function watchSession(base: FetchLike, { lost, dropped }: LostAnswers): FetchLike {
  const waiting = new Set<RequestId>();
  async function* events(res: Response): AsyncGenerator<EventSourceMessage> {
    try {
      for await (const event of eventsOf(res)) {
        waiting.delete(answered(event)!);
        yield event;
      }
    } finally {
      dropped();
      for (const id of waiting) lost(id);
      waiting.clear();
    }
  }
  return async (url, init) => {
    const id = init?.method === 'POST' ? asks(init.body) : undefined;
    if (id !== undefined) waiting.add(id);
    const res = await base(url, init);
    return init?.method !== 'POST' && isStream(res) ? streamed(res, events(res)) : res;
  };
}

/** The events of the stream and of those that go on with it, until one brings the answer. */
async function* whole(first: Response, id: RequestId, next: (last: string) => Promise<Response>, signal: AbortSignal | undefined, lost: (id: RequestId) => void): AsyncGenerator<EventSourceMessage> {
  let done = false;
  let last: string | undefined;
  let tried = 0;
  let wait = WAIT_MS;
  try {
    for (let res: Response | undefined = first; ; ) {
      if (res) {
        const opened = Date.now();
        for await (const event of eventsOf(res, (ms) => (wait = ms))) {
          if (event.id && event.id !== last) [last, tried] = [event.id, 0];
          done ||= answered(event) === id;
          yield event;
        }
        if (Date.now() - opened > STAYED_MS) tried = 0;
      }
      if (done || last === undefined || tried === TRIES) return;
      // The server's own time is never cut.
      await sleep(Math.min(wait * 1.5 ** tried++, Math.max(wait, WAIT_MAX_MS)), undefined, { signal });
      res = await next(last).catch(() => undefined);
      // It has no such streams.
      if (res?.status === 405) return;
      if (res && !isStream(res)) {
        await res.body?.cancel().catch(() => undefined);
        res = undefined;
      }
    }
  } catch (err) {
    // Closed while it waited.
    if (!signal?.aborted) throw err;
  } finally {
    if (!done) lost(id);
  }
}

/** Asks for what comes after an event, with the headers of the request itself. */
function rest(base: FetchLike, url: string | URL, { headers: sent, signal }: RequestInit, first: Response): (last: string) => Promise<Response> {
  // An answer to initialize brings the session's id itself.
  const session = first.headers.get('mcp-session-id');
  return (last) => {
    const headers = new Headers(sent);
    headers.delete('content-type');
    headers.set('accept', 'text/event-stream');
    if (session) headers.set('mcp-session-id', session);
    headers.set('last-event-id', last);
    return base(url, { method: 'GET', headers, signal });
  };
}

/** Until the stream ends. A dropped connection is an end like any other. */
async function* eventsOf(res: Response, retry?: (ms: number) => void): AsyncGenerator<EventSourceMessage> {
  const got: EventSourceMessage[] = [];
  const parser = createParser({ onEvent: (event) => void got.push(event), onRetry: retry });
  const text = new TextDecoder();
  const reader = res.body!.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (done || !value) return;
      parser.feed(text.decode(value, { stream: true }));
      yield* got.splice(0);
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

function streamed(res: Response, events: AsyncGenerator<EventSourceMessage>): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(out) {
      const { done, value } = await events.next();
      if (done) return out.close();
      const lines = value.data.split('\n').map((line) => `data: ${line}\n`);
      out.enqueue(encoder.encode(`${value.event ? `event: ${value.event}\n` : ''}${lines.join('')}\n`));
    },
    async cancel() {
      await events.return(undefined);
    },
  });
  return new Response(body, res);
}

const isStream = (res: Response): boolean => res.ok && res.body !== null && /^\s*text\/event-stream\s*(;|$)/i.test(res.headers.get('content-type') ?? '');

/** The id of the request that is sent. */
function asks(body: RequestInit['body']): RequestId | undefined {
  const msg = typeof body === 'string' ? parsed(body) : undefined;
  return isJSONRPCRequest(msg) ? msg.id : undefined;
}

/** The id of the request that an event answers. One with another name isn't read as a message. */
const answered = ({ event, data }: EventSourceMessage): RequestId | undefined => (!event || event === 'message' ? answers(parsed(data)) : undefined);
const answers = (msg: unknown): RequestId | undefined => (isJSONRPCResultResponse(msg) || isJSONRPCErrorResponse(msg) ? msg.id : undefined);

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
