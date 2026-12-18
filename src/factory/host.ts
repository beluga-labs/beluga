import type { Method } from '../ipc/api.js';
import { FACTORY_NOT_READY, type FactoryView } from '../shared/factory.js';

/**
 * What answers the `factory.*` methods on this daemon (BLG-1521). Until factories are built, no host
 * is attached: `factory.list` says none (so the app shows nothing new) and every other method answers
 * that factories aren't ready. The demo attaches its own host (machines/demo-scene.ts).
 */

export type FactoryMethod = Extract<Method, `factory.${string}`>;

export interface FactoryHost {
  readonly list: () => readonly FactoryView[];
  /** Any other factory method, with its checked arguments. */
  readonly call: (method: Exclude<FactoryMethod, 'factory.list'>, args: readonly unknown[]) => unknown;
}

const hosts = new WeakMap<object, FactoryHost>();

/**
 * More of the factory here, beside its host (BLG-1564: Runs With, factory/runs-here.ts): methods it
 * answers itself, and what it adds to this factory's own view (the first the host lists).
 */
export interface FactoryExtension {
  readonly handles: (method: string) => boolean;
  readonly call: (method: string, args: readonly unknown[]) => unknown;
  readonly view: (view: FactoryView) => FactoryView;
}

const extensions = new WeakMap<object, FactoryExtension>();

export const attachFactoryExtension = (session: object, ext: FactoryExtension | undefined): void => void (ext ? extensions.set(session, ext) : extensions.delete(session));

export const attachFactoryHost = (session: object, host: FactoryHost): void => void hosts.set(session, host);

/** The factories this Beluga is in: none without a host. */
export function factoriesOf(session: object): readonly FactoryView[] {
  const views = hosts.get(session)?.list() ?? [];
  const ext = extensions.get(session);
  return ext && views.length ? [ext.view(views[0]!), ...views.slice(1)] : views;
}

/** A factory method on this daemon's host, or the plain answer that factories aren't ready. */
export function factoryCall(session: object, method: Exclude<FactoryMethod, 'factory.list'>, args: readonly unknown[]): unknown {
  const host = hosts.get(session);
  const ext = extensions.get(session);
  // The factory here's own: the extension answers for it.
  if (host && ext?.handles(method) && args[0] === host.list()[0]?.id) return ext.call(method, args);
  if (!host) throw new Error(FACTORY_NOT_READY);
  return host.call(method, args);
}
