import type { StreamableHTTPReconnectionOptions } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { isJSONRPCErrorResponse, isJSONRPCRequest, isJSONRPCResultResponse, type RequestId } from '@modelcontextprotocol/sdk/types.js';
import { createParser } from 'eventsource-parser';

/**
 * Tells which requests can't be answered any more, because the stream that would bring the answer
 * ended. The SDK's transports say nothing then: whoever asked would wait without an end.
 */

export interface LostAnswers {
  /** No answer comes for this request. The server may have done what it asked. */
  readonly lost: (id: RequestId) => void;
  /** The one stream of the older HTTP+SSE ended, and the server's session with it. */
  readonly dropped: () => void;
}

/** How the SDK asks for the rest of a stream. Said here, as its last try is when the answer is lost. */
export const RESUMES: StreamableHTTPReconnectionOptions = { initialReconnectionDelay: 1_000, maxReconnectionDelay: 30_000, reconnectionDelayGrowFactor: 1.5, maxRetries: 2 };

/** Streamable HTTP: each request has a stream of its own, and the server may let it go on in another one, from its last event. */
export function watchRequests(base: FetchLike, { lost }: Pick<LostAnswers, 'lost'>): FetchLike {
  /** Requests whose stream ended and may go on, by its last event. */
  const paused = new Map<string, { readonly id: RequestId; failed: number }>();
  let closing: AbortSignal | null | undefined;
  const giveUp = (event: string): void => {
    const { id } = paused.get(event)!;
    paused.delete(event);
    lost(id);
  };
  const follow = (res: Response, id: RequestId): Response => {
    let last: string | undefined;
    let answered = false;
    return watched(res, (event) => {
      last = event.id || last;
      answered ||= answers(event.data) === id;
    }, () => {
      if (answered) return;
      if (last === undefined || closing?.aborted) return lost(id);
      paused.set(last, { id, failed: 0 });
    });
  };
  return async (url, init) => {
    if (init?.signal && init.signal !== closing) {
      closing = init.signal;
      // Closed, the transport asks for no more streams.
      closing.addEventListener('abort', () => [...paused.keys()].forEach(giveUp), { once: true });
    }
    const id = init?.method === 'POST' ? asks(init.body) : undefined;
    if (id !== undefined) {
      const res = await base(url, init);
      return isStream(res) ? follow(res, id) : res;
    }
    const event = init?.method === 'GET' ? new Headers(init.headers).get('last-event-id') : null;
    const was = event === null ? undefined : paused.get(event);
    if (event === null || !was) return base(url, init);
    let res: Response | undefined;
    try {
      res = await base(url, init);
      if (!isStream(res)) return res;
      paused.delete(event);
      return follow(res, was.id);
    } finally {
      // 405: it has no such streams, and the SDK doesn't ask again.
      if (paused.has(event) && (res?.status === 405 || ++was.failed >= RESUMES.maxRetries)) giveUp(event);
    }
  };
}

/** The older HTTP+SSE: one stream brings every answer. A new one is a new session, which knows nothing of what was asked. */
export function watchSession(base: FetchLike, { lost, dropped }: LostAnswers): FetchLike {
  const waiting = new Set<RequestId>();
  return async (url, init) => {
    const id = init?.method === 'POST' ? asks(init.body) : undefined;
    if (id !== undefined) waiting.add(id);
    const res = await base(url, init);
    if (init?.method === 'POST' || !isStream(res)) return res;
    return watched(res, ({ data }) => void waiting.delete(answers(data)!), () => {
      dropped();
      for (const one of waiting) lost(one);
      waiting.clear();
    });
  };
}

/** The same answer, with every event of its stream seen before it goes on, and its end, however it ends. */
function watched(res: Response, seen: (event: { readonly id?: string; readonly data: string }) => void, over: () => void): Response {
  const reader = res.body!.getReader();
  const text = new TextDecoder();
  const parser = createParser({ onEvent: seen });
  const body = new ReadableStream<Uint8Array>({
    async pull(out) {
      try {
        const { done, value } = await reader.read();
        if (!done) {
          parser.feed(text.decode(value, { stream: true }));
          return out.enqueue(value);
        }
        out.close();
      } catch (err) {
        out.error(err);
      }
      over();
    },
    cancel(why) {
      over();
      return reader.cancel(why);
    },
  });
  // Not a new Response: that one forgets its address.
  return Object.defineProperty(res, 'body', { value: body });
}

const isStream = (res: Response): boolean => res.ok && res.body !== null && /^\s*text\/event-stream\s*(;|$)/i.test(res.headers.get('content-type') ?? '');

/** The id of the request that is sent. */
function asks(body: RequestInit['body']): RequestId | undefined {
  const msg = typeof body === 'string' ? parsed(body) : undefined;
  return isJSONRPCRequest(msg) ? msg.id : undefined;
}

/** The id of the request that this answers. */
function answers(data: string): RequestId | undefined {
  const msg = parsed(data);
  return isJSONRPCResultResponse(msg) || isJSONRPCErrorResponse(msg) ? msg.id : undefined;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
