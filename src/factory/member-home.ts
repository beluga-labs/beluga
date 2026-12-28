import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { subscriptionHomeDir } from '../agent/runtime/subscription-home.js';
import type { SubscriptionRuntime } from '../shared/subscriptions.js';
import { MEMBER_PEER } from './sign-ins.js';

/**
 * Where what belongs to one member lies on a factory, and how a process starts as them: the one
 * place that knows (BLG-1892, docs/factory.md, A Linux user for each member). Today every member
 * shares the factory's one login: a member has a folder only that login can open, and a process
 * starts as Beluga does. A Linux user for each member later changes this file alone: `dir` is in
 * their home, and `launchAs` answers their user too.
 */

/** Whose: a member's (their peer id there), or the factory's own (''). */
export type HomeOwner = string;
export const FACTORY_HOME: HomeOwner = '';

/** How a process starts as an owner. */
export interface LaunchAs {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
}

export interface MemberHome {
  readonly owner: HomeOwner;
  readonly dir: string;
  /** Their tools: which, and how each is set up. No secret in it. */
  readonly tools: string;
  /** Their tools' values and sign-ins. */
  readonly secrets: string;
  /** A Chrome profile of their own. Nothing opens one yet: with one login, and one desktop for all, it would not be theirs alone. */
  readonly chrome: string;
  /** Where an agent's sign-in of theirs is kept (agent/runtime/subscription-home.ts makes and fills it). */
  subscription(runtime: SubscriptionRuntime, id: string): string;
  launchAs(env: Readonly<Record<string, string | undefined>>): LaunchAs;
}

const PRIVATE = 0o700;

export class MemberHomes {
  /** `dir`: the factory's folder (~/.beluga/factory). */
  constructor(private readonly dir: string) {}

  /** An owner's home, its folder there and closed to others. */
  of(owner: HomeOwner): MemberHome {
    const dir = this.dirOf(owner);
    mkdirSync(dir, { recursive: true, mode: PRIVATE });
    // One made before with other rights is closed again (Windows keeps the profile's own).
    if (process.platform !== 'win32') for (const d of [path.dirname(dir), dir]) if (d !== this.dir) chmodSync(d, PRIVATE);
    return {
      owner,
      dir,
      tools: path.join(dir, 'tools.json'),
      secrets: path.join(dir, 'tool-secrets.json'),
      chrome: path.join(dir, 'chrome'),
      subscription: (runtime, id) => subscriptionHomeDir(runtime, id),
      launchAs: (env) => ({ env, cwd: dir }),
    };
  }

  /** A member left: all of their home goes. Never the factory's own. */
  remove(peer: string): void {
    if (peer === FACTORY_HOME) throw new Error('The factory’s own folder stays.');
    rmSync(this.dirOf(peer), { recursive: true, force: true });
  }

  /** Named after a digest: what a member's id has in it never makes a path. */
  private dirOf(owner: HomeOwner): string {
    if (owner === FACTORY_HOME) return path.join(this.dir, 'own');
    if (!MEMBER_PEER.test(owner)) throw new Error('Not a member of this factory.');
    return path.join(this.dir, 'members', createHash('sha256').update(owner).digest('hex').slice(0, 32));
  }
}
