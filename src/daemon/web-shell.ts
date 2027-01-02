import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import type { StaticFiles } from './web-static.js';
import { type WebRoute, json } from './web.js';

/**
 * What the installed web app's worker (packages/mac/public/sw.js, docs/web.md "Installing it") needs of the web port:
 * small files of the page named by what's in them, so a kept page never mixes two versions; until when a kept page may
 * show with no signal; and which files there are, so an update's old ones go.
 */

/** Until when this browser's session is open (ms): the worker shows nothing it kept after that. */
export const UNTIL = 'x-beluga-until';

/** The page's own small files outside assets/: Vite doesn't put a hash in their names, so the page asks for them with one. */
const LOOSE = /(src|href)="(\/(?:web-start|web-app|zod-jitless|first-paint)\.(?:js|css))"/g;

const contentHash = (body: Buffer): string => createHash('sha256').update(body).digest('hex').slice(0, 12);

export function stamped(html: string, files: StaticFiles): string {
  return html.replace(LOOSE, (whole, attr: string, url: string) => {
    const body = files.serve(url, {})?.body;
    return body ? `${attr}="${url}?v=${contentHash(body)}"` : whole;
  });
}

/** Whether a small file was asked for by the hash of what's in it now: then it never changes. */
export const isStamped = (url: URL, body: Buffer | undefined): boolean => body !== undefined && url.searchParams.get('v') === contentHash(body);

const filesUnder = (root: string, dir: string): string[] => {
  try {
    return readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true }).flatMap((e) => (e.isFile() && !e.name.endsWith('.map') ? [`/${path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/')}`] : []));
  } catch {
    return [];
  }
};

/** GET /__beluga/files: every file named by its contents. `root`: the built UI. */
export const filesRoute =
  (root: () => string | undefined): WebRoute =>
  (req, res, url) => {
    if (url.pathname !== '/__beluga/files' || req.method !== 'GET') return false;
    const at = root();
    json(res, 200, { files: at ? ['assets', 'companion/assets', 'companion/_expo'].flatMap((dir) => filesUnder(at, dir)) : [] });
    return true;
  };
