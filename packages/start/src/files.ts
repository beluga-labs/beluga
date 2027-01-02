/**
 * Beluga's published code on this phone: for each build, the list of its files (`/v/<build>/files.json`) and the files
 * themselves, each checked against the list. It comes from this page's own address and nowhere else. Used by the page
 * (to get a build ready) and by its worker (to serve it).
 */
export interface SiteFile {
  /** What Beluga's page asks for. */
  readonly path: string;
  /** Where it is on this site. */
  readonly url: string;
  readonly size: number;
  readonly sha256: string;
  readonly type: string;
  /** A start needs it; the rest comes when it's asked for. */
  readonly start?: boolean;
}
interface List {
  readonly build: string;
  readonly version: string;
  readonly files: readonly SiteFile[];
}
export type Files = ReadonlyMap<string, SiteFile>;

const CACHE = 'beluga-files';
const AT_ONCE = 6;
const BUILD = /^[0-9a-f]{16}$/;
const listAt = (build: string): string => `/v/${build}/files.json`;
/** `own`: the worker leaves it to the network. */
const fromSite = (url: string): Promise<Response> => fetch(`${url}?own`, { credentials: 'omit', redirect: 'error' });

const known = new Map<string, Files>();
/** What a build is made of, as kept here. */
export async function filesOf(build: string): Promise<Files | undefined> {
  const there = known.get(build);
  if (there) return there;
  const res = BUILD.test(build) ? await (await caches.open(CACHE)).match(listAt(build)) : undefined;
  if (!res) return undefined;
  // By either address: the published pages ask for their small files where they are on this site.
  const files: Files = new Map(((await res.json()) as List).files.flatMap((f) => [[f.url, f], [f.path, f]]));
  known.set(build, files);
  return files;
}
/** The builds there are here. */
export async function buildsHere(): Promise<readonly string[]> {
  return (await (await caches.open(CACHE)).keys()).flatMap((r) => /^\/v\/([0-9a-f]{16})\/files\.json$/.exec(new URL(r.url).pathname)?.[1] ?? []);
}

const hex = (b: ArrayBuffer): string => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');

/** One file, from here or from the site. */
export async function file(f: SiteFile): Promise<Response> {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(f.url);
  if (hit) return hit;
  const res = await fromSite(f.url);
  if (!res.ok) throw new TypeError(`${f.url}: ${res.status}`);
  const body = await res.arrayBuffer();
  if (hex(await crypto.subtle.digest('SHA-256', body)) !== f.sha256) throw new TypeError(`${f.url} isn’t the published file`);
  const made = (): Response => new Response(body, { headers: { 'content-type': f.type } });
  // No room for it: it's fetched again next time.
  await cache.put(f.url, made()).catch(() => undefined);
  return made();
}

/** Whether a start needs nothing more. */
export async function isReady(build: string): Promise<boolean> {
  const files = await filesOf(build);
  if (!files) return false;
  const have = new Set((await (await caches.open(CACHE)).keys()).map((r) => new URL(r.url).pathname));
  return [...files.values()].every((f) => !f.start || have.has(new URL(f.url, location.origin).pathname));
}

/** `missing`: this site has no such build. */
export async function getReady(build: string, part: (done: number, mb: number) => void): Promise<'ready' | 'missing'> {
  const cache = await caches.open(CACHE);
  if (!BUILD.test(build)) return 'missing';
  // Asked each time a computer names it: one that was withdrawn (a hole was found in it) opens no more, kept here or not.
  if (await withdrawn(build)) return 'missing';
  if (!(await filesOf(build))) {
    const res = await fromSite(listAt(build));
    if (!res.ok) throw new TypeError(String(res.status));
    const text = await res.text();
    if ((JSON.parse(text) as List).build !== build) return 'missing';
    await cache.put(listAt(build), new Response(text, { headers: { 'content-type': 'application/json' } }));
  }
  const have = new Set((await cache.keys()).map((r) => new URL(r.url).pathname));
  const need = [...new Set((await filesOf(build))!.values())].filter((f) => f.start && !have.has(new URL(f.url, location.origin).pathname));
  const all = need.reduce((n, f) => n + f.size, 0);
  const mb = all / 1e6;
  let got = 0;
  const next = need.values();
  const one = async (): Promise<void> => {
    for (const f of next) {
      await file(f).catch(() => file(f));
      got += f.size;
      part(all ? got / all : 1, mb);
    }
  };
  if (need.length) part(0, mb);
  await Promise.all(Array.from({ length: AT_ONCE }, one));
  return 'ready';
}

/** Whether the site took this build back: a hole was found in it. Then it opens no more, kept here or not. No answer says nothing. */
export async function withdrawn(build: string): Promise<boolean> {
  const res = await fromSite(listAt(build)).catch(() => undefined);
  if (res?.status !== 404) return false;
  known.delete(build);
  await (await caches.open(CACHE)).delete(listAt(build));
  return true;
}

/** What no computer of this phone uses any more goes. */
export async function tidy(builds: readonly string[]): Promise<void> {
  const cache = await caches.open(CACHE);
  const live = new Set<string>();
  for (const b of builds) {
    live.add(listAt(b));
    for (const f of (await filesOf(b))?.values() ?? []) live.add(new URL(f.url, location.origin).pathname);
  }
  for (const r of await cache.keys()) if (!live.has(new URL(r.url).pathname)) await cache.delete(r);
}
