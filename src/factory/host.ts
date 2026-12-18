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

const parts = new WeakMap<object, ReadonlyMap<string, FactoryExtension>>();

/** Attach (or take off, with undefined) one part of the factory here; `key` names the part (Runs With is `runs`, Slack is `slack`). */
export function attachFactoryExtension(session: object, ext: FactoryExtension | undefined, key = 'runs'): void {
  const next = new Map(parts.get(session) ?? []);
  if (ext) next.set(key, ext);
  else next.delete(key);
  parts.set(session, next);
}

/** The parts as one: the first that handles a method answers it, and each adds to the view in turn. */
function extensionOf(session: object): FactoryExtension | undefined {
  const all = [...(parts.get(session)?.values() ?? [])];
  if (!all.length) return undefined;
  return {
    handles: (method) => all.some((e) => e.handles(method)),
    call: (method, args) => all.find((e) => e.handles(method))!.call(method, args),
    view: (view) => all.reduce((v, e) => e.view(v), view),
  };
}

export const attachFactoryHost = (session: object, host: FactoryHost): void => void hosts.set(session, host);

/** The factories this Beluga is in: none without a host. */
export function factoriesOf(session: object): readonly FactoryView[] {
  const views = hosts.get(session)?.list() ?? [];
  const ext = extensionOf(session);
  return ext && views.length ? [ext.view(views[0]!), ...views.slice(1)] : views;
}

/** A factory method on this daemon's host, or the plain answer that factories aren't ready. */
export function factoryCall(session: object, method: Exclude<FactoryMethod, 'factory.list'>, args: readonly unknown[]): unknown {
  const host = hosts.get(session);
  const ext = extensionOf(session);
  // The factory here's own: the extension answers for it.
  if (host && ext?.handles(method) && args[0] === host.list()[0]?.id) return ext.call(method, args);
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
