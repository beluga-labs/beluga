import { z } from 'zod';
import { MAX_SEED_CHARS } from '../shared/window-seed.js';

/**
 * Browsers on the web port (daemon/web-access.ts, docs/web.md): a join link for a new one,
 * the ones let in, revoking one (it's cut off at once), closing the port. Settings › Advanced ›
 * Web access and `beluga web` use them. Browser-safe: zod only.
 */

export const WEB_API = {
  // A one-time join link (10 minutes, one browser), opening the web port first when it's closed. → { url, expiresAt }
  // `via`: under the tailnet's or the public link's address instead of the web port's own.
  'web.link': { args: z.tuple([z.object({ listen: z.string().max(120).optional(), allowHosts: z.array(z.string().min(1).max(253)).max(20).optional(), insecureHttp: z.boolean().optional(), via: z.enum(['local', 'tailscale', 'public', 'funnel']).optional() }).optional()]) },
  // The ways in this computer offers besides its own: Tailscale when it's installed and logged in. → { tailscale?: { name } }
  'web.ways': { args: z.tuple([]) },
  // Is the port open, where, and the browsers let in. → { on, url?, sessions: [{ id, name, browser, os, createdAt, lastSeenAt, locked }], password: { set, setAt? } }
  'web.sessions.list': { args: z.tuple([]) },
  // Revoke a browser by id or name: its sockets close now and its cookie stops working. → the browser
  'web.sessions.revoke': { args: z.tuple([z.string().min(1).max(80)]) },
  // A browser saves a file of this computer's (a path), or a shared one (fetched here first): a one-time
  // link on the web port, good for a minute. → { url: "/download/<token>", name }
  'web.download': { args: z.tuple([z.union([z.object({ path: z.string().min(1).max(4096) }), z.object({ at: z.object({ owner: z.string().max(200), share: z.string().max(200), path: z.string().max(4096) }) })])]) },
  // The public link (`beluga web --public`, daemon/reach/public.ts): on, the web port behind a Cloudflare
  // quick tunnel (opened first when closed), reopened when cloudflared restarts and at every start until
  // turned off. → on: { url, link: { url, expiresAt } }; off: null
  'web.public': { args: z.tuple([z.boolean()]) },
  // On the tailnet (`beluga web --tailscale`, daemon/reach/tailscale.ts): Tailscale Serve in front
  // of the web port, at https://<box>.<tailnet>.ts.net; this machine's own login gets in without a link (BLG-655).
  // Reopened at every start until off. → on: { url, login?, link: { url, expiresAt } }; off: null
  'web.tailscale': { args: z.tuple([z.boolean()]) },
  // Public at an address that stays (`beluga web --funnel`): Tailscale Funnel in front of the web port. Needs the
  // password, as the public link does; Serve and Funnel share the address, so one takes the other's place. → as web.public
  'web.funnel': { args: z.tuple([z.boolean()]) },
  // The password a browser needs besides its link (daemon/web-password.ts): set or change it. Every browser has to give the new one. Only the app and `beluga web password`.
  'web.password.set': { args: z.tuple([z.string().min(1).max(400)]) },
  // No password any more: every browser is signed out. Refused while the public link is on.
  'web.password.clear': { args: z.tuple([]) },
  // A strong one to take. → "k7pq-m2xw-9htr-c4vn"
  'web.password.suggest': { args: z.tuple([]) },
  // The app's window tells what a browser takes over from it (shared/window-seed.ts): its look, how lists show, that the
  // welcome is done. Sent when it changes; kept in ~/.beluga/web-window.json for the next browser that opens.
  'web.window': { args: z.tuple([z.record(z.string().max(80), z.string().max(MAX_SEED_CHARS))]) },
  // A browser finished or skipped the welcome (a server with no app on it): the next browser isn't shown it. Sets that one mark, nothing else.
  'web.welcomed': { args: z.tuple([z.enum(['finished', 'skipped'])]) },
  // Connect a phone in its browser (daemon/web-connect.ts): one run that opens a way in, shows a code that always works and
  // follows the phone; `webConnect` in the state says how it goes. `password`: set first, when there is none. → the run
  'web.connect.start': { args: z.tuple([z.object({ password: z.string().min(1).max(400) }).optional()]) },
  // The link its code holds now (never in the shared state). → { url, expiresAt } | null
  'web.connect.link': { args: z.tuple([]) },
  // Try now instead of later, or a new link, or another phone after one is done. → the run
  'web.connect.again': { args: z.tuple([]) },
  // Stop: what was opened for it closes when no phone needs it.
  'web.connect.stop': { args: z.tuple([]) },
  // Close the web port and the public link (it stays closed across restarts until a new link opens it).
  'web.stop': { args: z.tuple([]) },
} as const;
