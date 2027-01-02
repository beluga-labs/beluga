/**
 * The app's own policy (the Mac app's, tauri.conf.json, without Tauri's parts): only its own
 * scripts, its own socket. On the web port a single injected script would be a shell, so it's sent
 * with every file. The socket's origin is named too, for browsers whose 'self' doesn't cover ws:.
 */
export function appCsp(host: string, https: boolean, also: readonly string[] = []): string {
  const socket = [`${https ? 'wss' : 'ws'}://${host}`, ...also].join(' ');
  return `default-src 'self'; connect-src 'self' ${socket};${also.length ? " frame-src 'self' blob: https://*.trycloudflare.com;" : ''} img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

/** The published page's (docs/web.md, "The start page"): besides, an iPhone's icon is made from a manifest written in the page. */
export const publishedCsp = (host: string, points: readonly string[]): string => `${appCsp(host, true, straightTo(points))}; manifest-src 'self' data:`;

/** What a page that finds its computer by itself may open besides: the meeting points, and a tunnel for the way around. */
export const straightTo = (points: readonly string[]): string[] => [...points.filter((p) => /^wss:\/\/[\w.-]+(?::\d+)?$/.test(p)), 'wss://*.trycloudflare.com'];
