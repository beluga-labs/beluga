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

export const attachFactoryHost = (session: object, host: FactoryHost): void => void hosts.set(session, host);

/** The factories this Beluga is in: none without a host. */
export const factoriesOf = (session: object): readonly FactoryView[] => hosts.get(session)?.list() ?? [];

/** A factory method on this daemon's host, or the plain answer that factories aren't ready. */
export function factoryCall(session: object, method: Exclude<FactoryMethod, 'factory.list'>, args: readonly unknown[]): unknown {
  const host = hosts.get(session);
  if (!host) throw new Error(FACTORY_NOT_READY);
  return host.call(method, args);
}
