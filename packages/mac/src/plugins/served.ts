import { useEffect, useSyncExternalStore } from 'react';
import type { PluginView } from '@beluga/plugins/model.js';
import { webServed } from '../lib/boot.js';

/**
 * Where a plugin's pages, programs and mods load from. In the app, from ports of this computer; in a browser or the
 * phone app, from Beluga's own address (src/daemon/web-plugins.ts), each page in a frame with no origin.
 */

/** What stands for this browser in a frame's address. On the phone, what its app lets a frame in by (src/companion/full-proxy.ts). */
const ticket = (): string => {
  const cookie = document.cookie.split('; ').find((c) => c.startsWith('beluga_frames='));
  if (cookie) return cookie.slice('beluga_frames='.length);
  try {
    return (JSON.parse(document.getElementById('beluga-web')?.textContent ?? '{}') as { frames?: string }).frames ?? '-';
  } catch {
    return '-';
  }
};
let mine: string | undefined;
const here = (): string => (mine ??= ticket());

/**
 * A browser that comes straight to its computer (docs/web.md) has no address a frame could load from: its computer
 * opens one for a while, for frames alone. Asked for again while any plugin shows, as it closes by itself.
 */
const link = (): { direct: boolean; frames(): Promise<{ base: string; ticket: string } | undefined> } | undefined => (globalThis as { belugaLink?: ReturnType<typeof link> }).belugaLink;
const RENEW_MS = 60_000;
const AGAIN_MS = 5_000;
let lent: { readonly base: string; readonly ticket: string } | undefined;
let users = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const waiting = new Set<() => void>();
async function borrow(): Promise<void> {
  clearTimeout(timer);
  const got = await link()?.frames().catch(() => undefined);
  if (got && (got.base !== lent?.base || got.ticket !== lent.ticket)) {
    lent = got;
    for (const w of [...waiting]) w();
  }
  clearTimeout(timer);
  if (users) timer = setTimeout(() => void borrow(), got ? RENEW_MS : AGAIN_MS);
}
/** Whether a plugin's frame has where to load from; it's asked for while anything uses this. */
export function useFramesReady(): boolean {
  const needed = webServed() && link()?.direct === true;
  const has = useSyncExternalStore((w) => (waiting.add(w), () => void waiting.delete(w)), () => lent?.base);
  useEffect(() => {
    if (!needed) return;
    if (users++ === 0) void borrow();
    return () => {
      if (--users === 0) clearTimeout(timer);
    };
  }, [needed]);
  return !needed || has !== undefined;
}
const origin = (): string => lent?.base ?? location.origin;
const word = (): string => lent?.ticket ?? here();

/** `<key>/<rev>/` of a plugin that is on. */
const spot = (plugin: PluginView): string => (plugin.base ? new URL(plugin.base).pathname.slice(1) : '-/0/');

/** The address of its files, ending with "/". */
export const filesOf = (plugin: PluginView): string => (webServed() ? `${origin()}/__plugin/${word()}/${spot(plugin)}` : plugin.base!);

/** The address of a program's page, out of the one it has on its computer. */
export function programAt(plugin: PluginView, url: string, program: string, project?: string): string {
  if (!webServed()) return url;
  const { pathname, search } = new URL(url);
  return `${origin()}/__plugin-run/${word()}/${spot(plugin).split('/')[0]}/${program}/${project === undefined ? '-' : encodeURIComponent(project)}${pathname}${search}`;
}

/** The module of its mod, which runs in this window. */
export const modAt = (plugin: PluginView): string => `${location.origin}/__plugin-mod/${spot(plugin)}${plugin.manifest!.mod}`;
