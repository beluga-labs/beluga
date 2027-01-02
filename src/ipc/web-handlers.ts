import os from 'node:os';
import path from 'node:path';
import type { Session } from '../core/session.js';
import { webAccessOf } from '../daemon/web-access.js';
import { keepWelcomed, keepWindow } from '../daemon/web-page.js';
import type { Args, Method } from './api.js';

/** What each `web.*` method does (see web-api.ts). */

type WebMethod = Extract<Method, `web.${string}`>;
type WebHandlers = { readonly [M in WebMethod]: (s: Session, ...args: Args<M>) => unknown };

export const WEB_HANDLERS = {
  'web.link': (s, opts) => webAccessOf(s).link(opts?.listen, opts?.allowHosts, opts?.insecureHttp, opts?.via),
  'web.ways': (s) => webAccessOf(s).ways(),
  'web.sessions.list': (s) => webAccessOf(s).status(),
  'web.sessions.revoke': (s, idOrName) => webAccessOf(s).revoke(idOrName),
  'web.password.set': (s, password) => webAccessOf(s).setPassword(password),
  'web.password.clear': (s) => webAccessOf(s).clearPassword(),
  'web.password.suggest': (s) => webAccessOf(s).suggestPassword(),
  'web.window': (_s, values) => keepWindow(values),
  'web.welcomed': (_s, how) => keepWelcomed(how),
  'web.connect.start': (s, opts) => webAccessOf(s).connectPhone(opts?.password),
  'web.connect.link': (s) => webAccessOf(s).connect.link() ?? null,
  'web.connect.again': (s) => webAccessOf(s).connect.again(),
  'web.connect.stop': (s) => webAccessOf(s).connect.stop(),
  'web.stop': (s) => webAccessOf(s).stop(),
  'web.tailscale': async (s, on) => {
    if (on) return webAccessOf(s).goTailscale();
    await webAccessOf(s).stopTailscale();
    return null;
  },
  'web.funnel': async (s, on) => {
    if (on) return webAccessOf(s).goFunnel();
    await webAccessOf(s).stopTailscale();
    return null;
  },
  'web.public': async (s, on) => {
    if (on) return webAccessOf(s).goPublic();
    webAccessOf(s).stopPublic();
    return null;
  },
  'web.download': async (s, target) => {
    const { files } = webAccessOf(s);
    if ('path' in target) return files.offer(path.resolve(target.path.replace(/^~(?=$|[\\/])/, os.homedir())));
    const name = target.at.path.split('/').pop() || 'download';
    const to = files.scratch(name);
    await s.download(target.at, { to });
    return files.offer(to, { name, temporary: true });
  },
} satisfies WebHandlers;
