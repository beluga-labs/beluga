import { useEffect, useSyncExternalStore } from 'react';
import { type PluginView, type PluginsState, NO_PLUGINS } from '@beluga/plugins/model.js';
import type { ManifestScreen } from '@beluga/plugins/manifest.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { safeWindow } from './safe.js';

/** This computer's plugins, on a page of another computer too: they are the window's. None in a window opened without them. */
export function usePlugins(): PluginsState {
  const { home } = useBeluga();
  const state = useSyncExternalStore(home.store.subscribe, () => home.store.getState().plugins ?? NO_PLUGINS);
  return safeWindow() ? NO_PLUGINS : state;
}

/** One plugin while it is on. */
export function usePlugin(id: string): PluginView | undefined {
  const { items, paused } = usePlugins();
  return paused ? undefined : items.find((p) => p.id === id && p.status === 'on');
}

/** How the plugin's screen that is open sits in the window; undefined on any other page. */
export function useScreenLayout(): ManifestScreen['layout'] | undefined {
  const plugins = usePlugins();
  const view = useApp((st) => st.view);
  if (view.kind !== 'plugin' || plugins.paused) return undefined;
  return plugins.items.find((p) => p.id === view.plugin && p.status === 'on')?.manifest?.screens.find((x) => x.id === view.screen)?.layout;
}

const COMMAND = 'beluga:plugin-command';
interface CommandFor {
  readonly plugin: string;
  readonly command: string;
  /** The screen it opens: only that screen's page hears it. */
  readonly screen?: string;
}
/** A screen's command, until its page is there to hear it (its program may still start). */
let held: (CommandFor & { readonly until: number }) | undefined;
const HOLD_MS = 60_000;

/** A command of a plugin was picked in ⌘K: its pages and its mod hear it; one with a screen, the page of that screen. */
export function sendCommand(plugin: string, command: string, screen?: string): void {
  const detail: CommandFor = { plugin, command, ...(screen ? { screen } : {}) };
  held = screen ? { ...detail, until: Date.now() + HOLD_MS } : undefined;
  document.dispatchEvent(new CustomEvent(COMMAND, { detail }));
}
/** The command that waits for this screen's page, once. */
export function takeCommand(plugin: string, screen: string | undefined): string | undefined {
  if (!held || !screen || held.plugin !== plugin || held.screen !== screen) return undefined;
  const { command, until } = held;
  held = undefined;
  return Date.now() < until ? command : undefined;
}
export function onCommand(plugin: string, fn: (command: string, screen?: string) => void): () => void {
  const l = (e: Event): void => {
    const d = (e as CustomEvent<CommandFor>).detail;
    if (d.plugin === plugin) fn(d.command, d.screen);
  };
  document.addEventListener(COMMAND, l);
  return () => document.removeEventListener(COMMAND, l);
}

let consents = 0;
const consentListeners = new Set<() => void>();
const consentChanged = (by: 1 | -1): void => {
  consents += by;
  for (const l of [...consentListeners]) l();
};
/** The sheet that turns a plugin on is open: no plugin's styles reach it. Called by the sheet while it shows. */
export const useConsentSheet = (): void =>
  useEffect(() => {
    consentChanged(1);
    return () => consentChanged(-1);
  }, []);
export const useConsentOpen = (): boolean => useSyncExternalStore((l) => (consentListeners.add(l), () => void consentListeners.delete(l)), () => consents > 0);
