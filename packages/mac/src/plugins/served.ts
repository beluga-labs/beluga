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

/** `<key>/<rev>/` of a plugin that is on. */
const spot = (plugin: PluginView): string => (plugin.base ? new URL(plugin.base).pathname.slice(1) : '-/0/');

/** The address of its files, ending with "/". */
export const filesOf = (plugin: PluginView): string => (webServed() ? `${location.origin}/__plugin/${here()}/${spot(plugin)}` : plugin.base!);

/** The address of a program's page, out of the one it has on its computer. */
export function programAt(plugin: PluginView, url: string, program: string, project?: string): string {
  if (!webServed()) return url;
  const { pathname, search } = new URL(url);
  return `${location.origin}/__plugin-run/${here()}/${spot(plugin).split('/')[0]}/${program}/${project === undefined ? '-' : encodeURIComponent(project)}${pathname}${search}`;
}

/** The module of its mod, which runs in this window. */
export const modAt = (plugin: PluginView): string => `${location.origin}/__plugin-mod/${spot(plugin)}${plugin.manifest!.mod}`;
