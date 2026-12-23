import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';

/** Requests that follow a redirect by themselves, so a server can't send your keys on to another one. */

export interface FetchRules {
  /** Headers that are for the first address only: they stay behind when a redirect leaves it. */
  readonly own?: readonly string[];
  /** Why this address may not be asked; undefined: it may. Checked for each step. */
  readonly refuse?: (url: URL) => string | undefined;
  /** What is sent (a code, a token) goes to the first address only. */
  readonly keepsBody?: boolean;
}

const REDIRECTS_MAX = 5;
const ALWAYS_OWN = ['authorization', 'cookie', 'proxy-authorization'];

const OWN_AGENT = ['undici.globalDispatcher.2', 'undici.globalDispatcher.1'];

/**
 * Node ends a request that hears nothing for 5 minutes, and a tool may work longer than that in
 * silence. Whoever asks sets the limit: its signal, or the agent's own time for a call.
 */
export function patientFetch(limits: { readonly headersTimeout: number; readonly bodyTimeout: number } = { headersTimeout: 0, bodyTimeout: 0 }): FetchLike {
  let dispatcher: unknown;
  return (url, init) => {
    // Of the class Node keeps to itself (the name says its version). Not there, in another Node: its 5 minutes stay.
    dispatcher ??= OWN_AGENT.flatMap((name) => {
      const its = (globalThis as Record<symbol, unknown>)[Symbol.for(name)] as { readonly constructor: new (o: object) => unknown } | undefined;
      return its?.constructor.name === 'Agent' ? [new its.constructor(limits)] : [];
    })[0];
    return fetch(url, { ...init, ...(dispatcher ? { dispatcher } : {}) } as RequestInit);
  };
}
const patient = patientFetch();

export function carefulFetch(rules: FetchRules, base: FetchLike = patient): FetchLike {
  return async (url, init) => {
    let at = new URL(url);
    let step: RequestInit = { ...init, redirect: 'manual' };
    for (let n = 0; ; n++) {
      const no = rules.refuse?.(at);
      if (no) throw new Error(no);
      const res = await base(at, step);
      const to = res.headers.get('location');
      if (![301, 302, 303, 307, 308].includes(res.status) || !to || !URL.canParse(to, at.href)) return res;
      await res.body?.cancel().catch(() => undefined);
      if (n === REDIRECTS_MAX) throw new Error('The server sent the request on too many times.');
      const next = new URL(to, at);
      const method = (step.method ?? 'GET').toUpperCase();
      const asGet = res.status === 303 ? method !== 'HEAD' : res.status < 303 && method === 'POST';
      const headers = new Headers(step.headers);
      if (asGet) {
        for (const h of ['content-type', 'content-length']) headers.delete(h);
        const { body: _sent, ...rest } = step;
        step = { ...rest, method: 'GET' };
      }
      if (next.origin !== at.origin) {
        if (rules.keepsBody && step.body !== undefined && step.body !== null) throw new Error('The server sent the sign-in on to another address, so Beluga stopped.');
        for (const h of [...ALWAYS_OWN, ...(rules.own ?? [])]) headers.delete(h);
      }
      step = { ...step, headers };
      at = next;
    }
  };
}
