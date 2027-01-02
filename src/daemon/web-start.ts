import type { IncomingMessage } from 'node:http';
import { computerName } from '../core/computer-name.js';
import type { Direct } from '../direct/direct.js';
import { fromOwnPage } from './web-join.js';
import type { Standing } from './web-sessions.js';
import { type WebRoute, json } from './web.js';

/**
 * What a phone that opens Beluga at the start page (docs/web.md, "The start page") asks its computer, over its own
 * connection and never another way: how it stands here, and what the page needs in it. The page and its code come from
 * the start page's site; this computer says which ones are its own (`build`), and sends data.
 */
export interface StartOptions {
  readonly direct: Direct;
  /** Whose connection this is. */
  readonly straight: (req: IncomingMessage) => string | undefined;
  readonly standing: (session: string) => Standing | undefined;
  /** How long it has to wait before the next password. */
  readonly waitMs: (session: string) => number;
  readonly passwordSet: () => boolean;
  /** This Beluga's page: undefined when it wasn't built here. */
  readonly build: () => string | undefined;
  readonly version: string;
  readonly home: () => string;
  /** The page's data (web-page.ts `pageData`), for a browser that is let in. */
  readonly data: (req: IncomingMessage) => object;
  readonly until: (req: IncomingMessage) => number | undefined;
}

const known = (o: StartOptions, req: IncomingMessage): string | undefined => {
  const session = o.straight(req);
  return session !== undefined && o.direct.byPage(session) ? session : undefined;
};

/** GET /__beluga/door: answered before it's let in. It has the code's word, or its own secret: nobody else can ask. */
export function doorRoute(o: StartOptions): WebRoute {
  return (req, res, url) => {
    if (url.pathname !== '/__beluga/door') return false;
    const session = known(o, req);
    if (session === undefined) return json(res, 404, { error: 'Not found' }), true;
    if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' }), true;
    const at = o.standing(session);
    const wait = at ? o.waitMs(at.id) : 0;
    json(res, 200, { state: at?.state ?? 'out', password: o.passwordSet(), name: computerName(), home: o.home(), version: o.version, build: o.build(), ...(wait > 0 ? { wait } : {}) });
    return true;
  };
}

/** POST /__beluga/hand: the code an iPhone's icon is made with (docs/web.md, "On an iPhone"). */
export function handRoute(o: StartOptions, codeOf: (session: string) => Promise<string | undefined>): WebRoute {
  return async (req, res, url) => {
    if (url.pathname !== '/__beluga/hand') return false;
    const session = known(o, req);
    if (session === undefined) return json(res, 404, { error: 'Not found' }), true;
    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }), true;
    if (!fromOwnPage(req, res)) return true;
    const code = await codeOf(session);
    json(res, 200, code ? { code } : {});
    return true;
  };
}

/** GET /__beluga/page: what goes into the page, for one that is let in. */
export function pageDataRoute(o: StartOptions): WebRoute {
  return (req, res, url) => {
    if (url.pathname !== '/__beluga/page') return false;
    if (known(o, req) === undefined) return json(res, 404, { error: 'Not found' }), true;
    if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' }), true;
    json(res, 200, { data: o.data(req), until: o.until(req), version: o.version, build: o.build() });
    return true;
  };
}
