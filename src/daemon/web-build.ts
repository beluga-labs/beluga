import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Which build of Beluga's page this is (docs/web.md, "Publishing the start page"). The start page keeps a copy of each
 * released one, and a phone takes the code from there, never from a computer: the computer only says which. So the
 * computer and the publisher (scripts/publish-start-page.mjs) work the name out here, both in the same way.
 */

export interface WebFile {
  /** The address the page asks for: `/web-start.js`, `/assets/main-abc.js`; `/` and `/companion/` are the two pages. */
  readonly path: string;
  /** Where it is under the web root. */
  readonly file: string;
  /** Its name says what's in it (Vite's and Expo's hashes), so it never changes under its address. */
  readonly hashed: boolean;
}

/** As in web-static.ts, and Expo's pictures for sharper screens (`name.<hash>@3x.png`). */
const HASHED = /^(?:companion\/)?(?:assets|_expo)\/.+[-.][A-Za-z0-9_-]{8,}(?:@\dx)?\.[a-z0-9]+$/;
/** The port's own, or the site's: its worker, the connecting part, the manifest and the pages of a first visit. */
const NOT_THE_PAGES = new Set(['sw.js', 'link.js', 'manifest.webmanifest', 'ready.js', 'warm.js']);
/** Git or a tool may have changed the line ends of these on Windows. */
const TEXT = /\.(?:html|js|mjs|css|json|svg|txt)$/;
const PAGES: Readonly<Record<string, string>> = { 'index.html': '/', 'companion/index.html': '/companion/' };

/** As a browser writes it: `[id]` stays as it is, a space doesn't. */
const address = (file: string): string => new URL(`http://x/${file.replace(/[%?#]/g, encodeURIComponent)}`).pathname;

/** Everything under the web root that Beluga's page or Companion can ask for, sorted by address. */
export function webFiles(root: string): WebFile[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    // The desktop app's other windows (call.html, popup.html…) are pages of their own, which no browser opens.
    .filter((f) => !f.endsWith('.map') && !/(?:^|\/)\./.test(f) && !NOT_THE_PAGES.has(f) && (!f.endsWith('.html') || f in PAGES))
    .map((file) => ({ path: PAGES[file] ?? address(file), file, hashed: HASHED.test(file) }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The build's name: 16 hex. Undefined where there's no built page. */
export function webBuildOf(root: string): string | undefined {
  if (!existsSync(path.join(root, 'index.html'))) return undefined;
  const all = createHash('sha256');
  for (const { path: at, file, hashed } of webFiles(root)) {
    // A name with a hash stands for its contents: reading those 30 MB would hold up the computer for nothing.
    all.update(`${at}\n`);
    if (hashed) continue;
    const body = readFileSync(path.join(root, file));
    const same = TEXT.test(file) ? Buffer.from(body.toString('latin1').replaceAll('\r\n', '\n'), 'latin1') : body;
    all.update(`${createHash('sha256').update(same).digest('hex')}\n`);
  }
  return all.digest('hex').slice(0, 16);
}
