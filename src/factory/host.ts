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

/**
 * On a factory (BLG-1523): what a member may call, and which items they may not see. The daemon's
 * server asks it for every member's call, snapshot and action. Unset: a member is refused everything.
 */
export interface MemberPolicy {
  /** Why `peer` may not make this call, or undefined. */
  readonly refuses: (peer: string, method: string, args: readonly unknown[]) => string | undefined;
  /** The workspace and plan ids `peer` may not see. */
  readonly hidden: (peer: string) => ReadonlySet<string>;
  /** The factory's admins (told what waits for a member who's away). */
  readonly admins: () => readonly string[];
}

const policies = new WeakMap<object, MemberPolicy>();

export const attachMemberPolicy = (session: object, policy: MemberPolicy): void => void policies.set(session, policy);
export const memberPolicyOf = (session: object): MemberPolicy | undefined => policies.get(session);
