import type { Method } from '../ipc/api.js';
import { FACTORY_NOT_READY, type FactoryView, type Runner, RunsWith } from '../shared/factory.js';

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
  /** Keep what new work runs with (BLG-1572): a workspace id, or `sentinel:<id>`. */
  readonly keepRunsWith?: (key: string, runsWith: RunsWith) => void;
  /** Whose a conversation is ('' the factory's own; undefined: not a factory item: BLG-1571). */
  readonly ownerOf?: (channel: string) => string | undefined;
  /** The factory's own runners (its subscriptions, keys, local models). */
  readonly runnerList?: () => readonly Runner[];
  /** What an item runs with from its next run. */
  readonly setRunsWith?: (workspaceId: string, runsWith: RunsWith | undefined) => void;
}

/** This daemon's factory extension, when it is a factory. */
export const factoryExtensionOf = (session: object): FactoryExtension | undefined => extensions.get(session);

const extensions = new WeakMap<object, FactoryExtension>();

export const attachFactoryExtension = (session: object, ext: FactoryExtension | undefined): void => void (ext ? extensions.set(session, ext) : extensions.delete(session));

export const attachFactoryHost = (session: object, host: FactoryHost): void => void hosts.set(session, host);

/** The factories this Beluga is in: none without a host. */
export function factoriesOf(session: object): readonly FactoryView[] {
  const views = hosts.get(session)?.list() ?? [];
  const ext = extensions.get(session);
  return ext && views.length ? [ext.view(views[0]!), ...views.slice(1)] : views;
}

/**
 * The Runs With picked when work started on this factory (BLG-1572: startChat, startWorktree,
 * plans.create and sentinel.create take one), kept for its runs. Not a factory, or none picked: nothing.
 */
export function keepRunsWith(session: object, key: string | undefined, runsWith: unknown): void {
  if (!key || runsWith === undefined) return;
  extensions.get(session)?.keepRunsWith?.(key, RunsWith.parse(runsWith));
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
  /** Work a member moved here (BLG-1536): made Private when they picked it (it's theirs already). */
  readonly arrived?: (workspaceId: string, access: 'private') => void;
}

const policies = new WeakMap<object, MemberPolicy>();

export const attachMemberPolicy = (session: object, policy: MemberPolicy): void => void policies.set(session, policy);
export const memberPolicyOf = (session: object): MemberPolicy | undefined => policies.get(session);
