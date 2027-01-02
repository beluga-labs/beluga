import type { IncomingMessage } from 'node:http';
import type { Direct } from '../direct/direct.js';
import { fromOwnPage, readBody } from './web-join.js';
import { type WebRoute, json } from './web.js';

/**
 * /__beluga/direct: how a browser that is let in gets to come straight to this computer (src/direct). POST `{key}` from
 * Beluga's page over the public link makes it known, once, with a key of its own; GET says where this computer can be met
 * now; POST …/kept, over a straight connection, says that it has all it needs to start without an address; POST …/frames asks
 * for an address for plugins' frames, for a few minutes.
 */
export function straightRoute(on: {
  readonly direct: Direct;
  readonly sessionOf: (req: IncomingMessage) => string | undefined;
  /** The browser a straight connection is from. */
  readonly straight: (req: IncomingMessage) => string | undefined;
  /** Where a browser may become known from. */
  readonly may: (req: IncomingMessage) => boolean;
  readonly settled: (session: string) => void;
  /** What stands for this session in the address of a plugin's frame (web-plugins.ts). */
  readonly ticket: (session: string) => string | undefined;
}): WebRoute {
  return async (req, res, url) => {
    if (!/^\/__beluga\/direct(?:\/kept|\/frames)?$/.test(url.pathname)) return false;
    const session = on.sessionOf(req);
    if (!session) return json(res, 401, { error: 'Not signed in' }), true;
    const straight = on.straight(req) !== undefined;
    if (req.method === 'GET' && url.pathname === '/__beluga/direct') return json(res, 200, await on.direct.words()), true;
    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }), true;
    if (!fromOwnPage(req, res)) return true;
    if (url.pathname.endsWith('/kept')) {
      if (!straight) return json(res, 403, { error: 'Only over a straight connection' }), true;
      on.direct.settled(session);
      on.settled(session);
      res.writeHead(204, { 'cache-control': 'no-store' });
      res.end();
      return true;
    }
    if (url.pathname.endsWith('/frames')) {
      const ticket = on.ticket(session);
      if (!straight || !ticket) return json(res, 403, { error: 'This address shows them itself' }), true;
      const base = await on.direct.borrow(new URL(String(req.headers.origin)).origin).catch(() => undefined);
      if (base) json(res, 200, { base, ticket });
      else json(res, 503, { error: 'No way in for plugins now' });
      return true;
    }
    // Only where the page itself came by: a straight connection can't make another key known.
    if (straight || !on.may(req)) return json(res, 403, { error: 'This address needs nothing of the kind' }), true;
    let key: unknown;
    try {
      key = (JSON.parse((await readBody(req, 2_048)) ?? '') as { key?: unknown }).key;
    } catch {
      key = undefined;
    }
    if (typeof key !== 'string') return json(res, 400, { error: 'That isn’t a key' }), true;
    try {
      await on.direct.start();
      json(res, 200, await on.direct.know(session, key));
    } catch {
      json(res, 400, { error: 'That isn’t a key' });
    }
    return true;
  };
}
