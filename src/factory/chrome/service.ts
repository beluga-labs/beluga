import { currentAsker } from '../../core/client-context.js';
import type { RunChromeHere } from '../../agent/types.js';
import { ToolTarget } from '../../shared/factory-tools.js';
import type { FactoryChrome } from '../../shared/factory-chrome.js';
import type { Care } from '../../shared/factory-care.js';
import type { FactoryView, SignInTarget } from '../../shared/factory.js';
import type { FactoryExtension } from '../host.js';
import { FACTORY_HOME, type HomeOwner } from '../member-home.js';
import type { MemberPort } from '../member-ports.js';
import type { Chromes } from './chromes.js';

/**
 * `factory.chrome.*` on a factory: each member opens, stops and removes their own Chrome there, and the
 * admins the factory's own. A member's screen is for that member alone: an admin has no way to it here.
 */

const ADMINS_ONLY = 'Only an admin opens the factory’s own Chrome. Set up your own instead.';
const FROM_YOUR_APP = 'Your own Chrome is set up from your app.';

export interface ChromeServiceDeps {
  readonly name: () => string;
  readonly isAdmin: (peer: string) => boolean;
  readonly isMember: (peer: string) => boolean;
  /** Members who asked an admin to install it, kept until it is there. */
  readonly asks: { get(): readonly string[]; set(peers: readonly string[]): void };
  /** What waits for a person (doctor/care.ts). */
  readonly care: () => { waiting(owner: HomeOwner): readonly Care[]; forAdmins(): readonly Care[]; recheck(): Promise<void> } | undefined;
  readonly whaleName: (id: string) => string | undefined;
  readonly asker?: () => string | undefined;
}

const memberAsking = (): string | undefined => {
  const by = currentAsker();
  return by?.kind === 'member' ? by.id : undefined;
};

export class FactoryChromeHere implements FactoryExtension {
  constructor(
    readonly chromes: Chromes,
    private readonly deps: ChromeServiceDeps,
  ) {}

  handles(method: string): boolean {
    return method.startsWith('factory.chrome.');
  }

  /** What waits for this member there; and for an admin what only an admin can do, and who asked for a Chrome. */
  view(v: FactoryView): FactoryView {
    const peer = (this.deps.asker ?? memberAsking)();
    const admin = peer === undefined || this.deps.isAdmin(peer);
    const care = this.deps.care();
    const named = (list: readonly Care[]): Care[] => list.map((c) => ({ ...c, whales: c.whales.flatMap((id) => this.deps.whaleName(id) ?? []) }));
    const mine = peer && care ? named(care.waiting(peer).filter((c) => c.finding.who === 'you')) : [];
    const own = admin && care ? [...named(care.waiting(FACTORY_HOME).filter((c) => c.finding.who === 'you')), ...care.forAdmins()] : [];
    const asks = admin && this.chromes.missing().length ? this.deps.asks.get().filter(this.deps.isMember) : [];
    return { ...v, you: { ...v.you, ...(mine.length ? { care: mine } : {}) }, ...(own.length ? { care: own } : {}), ...(asks.length ? { chromeAsks: [...asks] } : {}) };
  }

  async memberRemoved(peer: string): Promise<void> {
    this.deps.asks.set(this.deps.asks.get().filter((p) => p !== peer));
    await this.chromes.remove(peer);
  }

  async call(method: string, args: readonly unknown[]): Promise<unknown> {
    const peer = (this.deps.asker ?? memberAsking)();
    const target = (): HomeOwner => this.ownerFor(ToolTarget.parse(args[1]), peer);
    switch (method) {
      case 'factory.chrome.status':
        // The one whose window is open says so: it isn't stopped, and its sign-in is noticed.
        if (args[1] !== undefined) this.chromes.watching(target());
        return this.status(peer);
      case 'factory.chrome.open':
        return this.chromes.open(target());
      case 'factory.chrome.stop':
        await this.chromes.stop(target());
        return this.status(peer);
      case 'factory.chrome.remove':
        await this.chromes.remove(target());
        return this.status(peer);
      case 'factory.chrome.ask':
        if (peer && !this.deps.asks.get().includes(peer)) this.deps.asks.set([...this.deps.asks.get(), peer].slice(-200));
        return this.status(peer);
      default:
        throw new Error('This factory’s Beluga doesn’t know that yet. An admin updates it.');
    }
  }

  status(peer: string | undefined): FactoryChrome {
    const cant = this.chromes.cant();
    const missing = cant ? [] : this.chromes.missing();
    const admin = peer === undefined || this.deps.isAdmin(peer);
    const { why: _w, ...own } = this.chromes.view(FACTORY_HOME);
    return {
      v: 1,
      mine: peer ? this.chromes.view(peer) : { state: 'missing' },
      factory: admin ? this.chromes.view(FACTORY_HOME) : own,
      missing,
      ...(cant ? { cant } : {}),
      ...(peer && missing.length && this.deps.asks.get().includes(peer) ? { asked: true } : {}),
    };
  }

  /** A member's app asks for a port: only the screen of their own Chrome, or for an admin the factory's own. */
  reach(peer: string, port: number): MemberPort | undefined {
    const may = (): boolean => {
      const owner = this.chromes.ownerOfPort(port);
      return owner !== undefined && this.deps.isMember(peer) && (owner === peer || (owner === FACTORY_HOME && this.deps.isAdmin(peer)));
    };
    return may() ? { host: '127.0.0.1', still: may } : undefined;
  }

  /** What a run has of a Chrome there: its owner's, while it works for them alone. Undefined: they have none there. */
  forRun(owner: HomeOwner, still: () => boolean): RunChromeHere | undefined {
    if (!this.chromes.isSetUp(owner)) return undefined;
    const mine = owner !== FACTORY_HOME;
    return {
      ids: async () => (still() ? this.chromes.ids(owner) : []),
      wake: async () => (still() ? this.chromes.wake(owner) : 'another person joined this turn, so their Chrome is not used in it any more'),
      computer: mine ? `the user’s own Chrome on ${this.deps.name()}` : `${this.deps.name()}’s own Chrome`,
      howTo: `${mine ? 'The user signs in' : 'An admin signs in'} at Settings › Devices › ${this.deps.name()} › ${mine ? 'My Tools There' : 'Shared by Everyone'} › Chrome, with the Claude account ${mine ? 'they use' : 'it uses'} on ${this.deps.name()}. Do not try another way to reach a browser.`,
    };
  }

  /** Checked here, whatever the app showed. */
  private ownerFor(target: SignInTarget, peer: string | undefined): HomeOwner {
    if (target === 'factory') {
      if (peer !== undefined && !this.deps.isAdmin(peer)) throw new Error(ADMINS_ONLY);
      return FACTORY_HOME;
    }
    if (!peer) throw new Error(FROM_YOUR_APP);
    return peer;
  }
}
