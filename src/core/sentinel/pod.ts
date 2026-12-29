import type { Complete } from '../../agent/runtime/types.js';
import { botChannel, botOf } from './bot.js';
import type { SentinelChats } from './chat.js';
import { type EndNote, type LooseEnd, TRUST_AFTER, dismiss, dueEnds, endsBrief, handedBack, isOpen, isShown, keyOf, looked, note, provenIn, putOff, reminded, remindersDue, reopen, settle, take, takeBrief } from './ends.js';
import { PodLedger } from './ledger.js';
import type { Sentinel } from './model.js';
import { type LookInput, type Signals, habitOffers, mayInvite, offersShown, whyNoLook } from './offers.js';
import { type Digest, digestText, leadLook, offersLook } from './pod-agent.js';
import { type PodView, type Spent, lately, mayInterrupt } from './pod-sense.js';

/**
 * What the whales share (docs/sentinel-bots.md): the loose ends each keeps, the one budget for
 * interrupting you, the lead that joins what belongs together, and what the pod page offers. The
 * rules are in ends.ts, pod-sense.ts and offers.ts; the records in ledger.ts.
 */

/** What only the daemon knows: your agent for one question, how your plan stands, and what you did lately. */
export interface PodSources {
  readonly complete: () => { readonly complete: Complete; readonly label: string } | undefined;
  readonly look: () => Omit<LookInput, 'now' | 'lastAt'>;
  readonly signals: () => Promise<Signals>;
  readonly digest: (signals: Signals) => Promise<Digest>;
}

export interface PodDeps {
  readonly file: string | undefined;
  readonly now: () => number;
  readonly newId: (prefix: string) => string;
  readonly items: () => readonly Sentinel[];
  readonly chats: SentinelChats;
  readonly clean: (id: string, text: string) => string;
  readonly planUsed: (() => number | undefined) | undefined;
  readonly shows: (view: PodView) => void;
  readonly says: (s: Sentinel, end: LooseEnd) => void;
  /** Your agent, asked as your word in its chat → whether it could be. */
  readonly ask: ((prompt: string, channel: string, shown: string) => string | undefined) | undefined;
  /** Ends when that turn does, however it went. */
  readonly wait: ((request: string) => Promise<unknown>) | undefined;
  /** The same as nobody's word: it goes only as far as its own access. */
  readonly quietly: ((s: Sentinel, prompt: string) => boolean) | undefined;
  readonly asksTrust: (s: Sentinel, sort: string, times: number) => void;
  readonly changed: (keys: readonly string[]) => void;
  readonly sources: PodSources | undefined;
}

const HOUR = 3_600_000;
const LEAD_EVERY = 6 * HOUR;
const LEAD_PLAN_MOST = 60;
const SIGNALS_EVERY = 6 * HOUR;
/** A look that failed isn't tried again at once. */
const LOOK_AGAIN = 12 * HOUR;

export class Pod {
  readonly ledger: PodLedger;
  private spent: readonly Spent[] = [];
  private lastLead = 0;
  private lastSignals = 0;
  private lastTry = 0;
  private asked = 0;
  private busy = false;
  private readonly stopping = new AbortController();

  constructor(private readonly deps: PodDeps) {
    this.ledger = new PodLedger(deps.file, deps.now, (keys, remote) => {
      this.show();
      if (!remote) deps.changed(keys);
    });
    this.sawItems();
  }

  stop(): void {
    this.stopping.abort();
  }

  view(): PodView {
    const { ledger } = this;
    const said = ledger.said;
    const known = new Set(this.deps.items().map((s) => s.id));
    const offers = offersShown(ledger.offers, said.no, said.answered);
    const invite = mayInvite({ hadWhale: ledger.has('had') || known.size > 0, invited: ledger.has('invited'), offers: offers.length, asked: this.asked });
    return { ends: ledger.ends().filter((e) => known.has(e.sentinelId)), joined: ledger.lead?.joined ?? [], alone: ledger.alone(), offers, ...(ledger.look ? { look: ledger.look } : {}), ...(invite ? { invite: true as const } : {}) };
  }
  private show = (): void => {
    if (!this.stopping.signal.aborted) this.deps.shows(this.view());
  };

  /** A whale came or went. */
  sawItems(): void {
    if (this.deps.items().length) this.ledger.set('had');
  }
  removed(id: string): void {
    this.ledger.forget(id);
  }

  // ---- what a whale's agent does

  /** Whether this whale keeps loose ends here: one of a friend's, a factory's or a teammate's keeps none yet. */
  keepsFor = (s: Sentinel): boolean => !s.from && !s.friend && !s.askedBy && !s.team;

  brief(s: Sentinel): string[] {
    if (!this.keepsFor(s)) return [];
    const items = this.deps.items();
    return endsBrief(this.view().ends, s.id, this.deps.now(), (id) => ((x) => x && botOf(x).name)(items.find((x) => x.id === id)));
  }

  /** It found something → what its agent is told. */
  note(s: Sentinel, given: EndNote, runId?: string): string {
    const clean = <T extends string | undefined>(t: T): T => (t === undefined ? t : (this.deps.clean(s.id, t) as T));
    const n: EndNote = { ...given, title: clean(given.title), why: clean(given.why), ...(given.found ? { found: clean(given.found) } : {}), ...(given.options ? { options: given.options.map((o) => ({ label: clean(o.label), plan: clean(o.plan) })) } : {}) };
    const at = this.deps.now();
    const got = note(this.ledger.ends(), s.id, n, at, this.deps.newId('le'), runId);
    if (got.is === 'kept') return `The user closed “${got.end.title}” (${got.end.outcome === 'ignored' ? 'not important to them' : 'they said it is done'}), so it stays closed. Leave it out of your report. Only when it is really different now, note it again and say in changed what is.`;
    this.ledger.putEnds([got.end]);
    this.goesAlone(s, got.end);
    const mark = `In your report, put \`finding:${got.end.key}\` alone on the line after the words about it.`;
    return got.is === 'same' ? `Kept with the one you have (${got.end.id}, key ${got.end.key}). They know of it: tell them only what changed, if anything did.` : `${got.is === 'back' ? 'Opened again' : 'Noted'}: ${got.end.id}, key ${got.end.key}. ${mark}`;
  }

  /** Of a sort you let it do alone: it starts what it would do first, as far as its own access goes. */
  private goesAlone(s: Sentinel, e: LooseEnd): void {
    const first = e.options[0];
    if (e.state !== 'waiting' || !first || !e.sort || s.access === 'look' || s.paused || !this.ledger.aloneOf(s.id).includes(e.sort)) return;
    const prompt = `${takeBrief(e, first)}\n\n(The user lets you do this sort of fix without asking, so nobody tapped: you started it. Say in a line what you started. What your access doesn’t allow stays a loose end with its options.)`;
    if (this.deps.quietly?.(s, prompt)) this.ledger.putEnds([take(e, first.label, this.deps.now(), true)]);
  }

  close(s: Sentinel, ref: string, proof: string): string {
    const e = this.ledger.ends().find((x) => x.sentinelId === s.id && isOpen(x) && (x.id === ref || x.key === keyOf(ref)));
    if (!e) throw new Error('You keep no open loose end by that name');
    const next = settle(e, this.deps.clean(s.id, proof), this.deps.now());
    this.ledger.putEnds([next]);
    if (e.sort && e.picked && s.access !== 'look' && !this.ledger.aloneOf(s.id).includes(e.sort)) {
      const times = provenIn(this.ledger.ends(), s.id, e.sort);
      const key = `trust:${e.sort}`;
      if (times >= TRUST_AFTER && this.deps.chats.noticedOf(s.id)[key] === undefined && !this.deps.chats.askOf(s.id)) {
        this.deps.chats.notice(s.id, key);
        this.deps.asksTrust(s, e.sort, times);
      }
    }
    return `Closed: ${next.title}. Say so in one short line.`;
  }

  /** What it should look at again now, for its next thought. */
  due = (id: string): LooseEnd[] => dueEnds(this.view().ends, id, this.deps.now());
  /** It thought about these: not again before their time, unless it said something else. */
  lookedAt(ids: readonly string[]): void {
    const now = this.deps.now();
    this.ledger.putEnds(this.ledger.ends().filter((e) => ids.includes(e.id) && isOpen(e) && (e.checkAt ?? 0) <= now).map((e) => looked(e, now)));
  }

  // ---- what you do

  private need(id: string): { readonly end: LooseEnd; readonly s: Sentinel } {
    const end = this.ledger.ends().find((e) => e.id === id);
    const s = end && this.deps.items().find((x) => x.id === end.sentinelId);
    if (!end || !s) throw new Error('That is no longer here');
    return { end, s };
  }

  /** You tapped one of its options: its agent does it, in its chat. */
  tap(id: string, label: string): void {
    const { end, s } = this.need(id);
    if (!isOpen(end)) throw new Error('That is settled already');
    if (end.state === 'working') throw new Error(`${botOf(s).name} is on it already`);
    const option = end.options.find((o) => o.label === label);
    if (!option) throw new Error('That is not one of its options any more');
    if (!this.deps.ask) throw new Error('This needs the Beluga app with your agent on');
    const request = this.deps.ask(takeBrief(end, option), botChannel(s.id), label);
    if (!request) throw new Error('Your agent couldn’t be asked: try again');
    this.ledger.putEnds([take(end, label, this.deps.now())]);
    this.back(id, request);
  }
  /** Once its agent is done: what it neither settled nor put work on waits for you again. */
  private back(id: string, request: string): void {
    const done = (): void => {
      const e = this.ledger.ends().find((x) => x.id === id);
      const next = e && handedBack(e, this.deps.now());
      if (next && next !== e && !this.stopping.signal.aborted) this.ledger.putEnds([next]);
    };
    void this.deps.wait?.(request).then(done, done);
  }
  settleBy(id: string, how: 'done' | 'ignored' | 'open'): void {
    const { end } = this.need(id);
    const at = this.deps.now();
    if (how === 'open') return isOpen(end) ? undefined : this.ledger.putEnds([reopen(end, at)]);
    if (isOpen(end)) this.ledger.putEnds([dismiss(end, how, at)]);
  }
  later(id: string, until: number): void {
    const { end } = this.need(id);
    const at = this.deps.now();
    if (!isOpen(end)) throw new Error('That is settled already');
    if (until <= at) throw new Error('Pick a time still ahead');
    this.ledger.putEnds([putOff(end, until, at)]);
  }
  setAlone(sentinelId: string, sort: string, yes: boolean): void {
    const was = this.ledger.aloneOf(sentinelId);
    this.ledger.setAlone(sentinelId, yes ? [...new Set([...was, keyOf(sort)])] : was.filter((x) => x !== sort));
  }
  offerAnswer(id: string, yes: boolean): void {
    const offer = this.ledger.offers.find((o) => o.id === id);
    if (offer) this.ledger.answered(offer, yes);
  }
  /** One comes by to invite you: written down before it shows, so it is once whatever happens. → whether it may. */
  invited(): boolean {
    if (!this.view().invite) return false;
    this.ledger.set('invited');
    return true;
  }

  // ---- one budget for all of them

  /** A whale wants to interrupt you by itself. → whether it may; else it only says it in its chat. */
  spend(urgent = false): boolean {
    const now = this.deps.now();
    if (!mayInterrupt(this.spent, now, urgent)) return false;
    this.spent = [...lately(this.spent, now), { at: now, ...(urgent ? { urgent: true as const } : {}) }];
    return true;
  }

  // ---- now and then

  tick(): void {
    const now = this.deps.now();
    this.reminds(now);
    void this.looks(now).catch(() => undefined);
  }

  private reminds(now: number): void {
    const items = this.deps.items();
    const due = remindersDue(this.view().ends, now);
    if (!due.length) return;
    this.ledger.putEnds(due.map((e) => reminded(e, now)));
    for (const e of due) this.deps.says(items.find((s) => s.id === e.sentinelId)!, e);
  }

  /** One quiet question at a time, and only when something changed or the week has room. */
  private async looks(now: number): Promise<void> {
    const { sources } = this.deps;
    if (!sources || this.busy) return;
    this.busy = true;
    try {
      await this.lead(now, sources);
      if (now - this.lastSignals > SIGNALS_EVERY) {
        this.lastSignals = now;
        await this.offers(now, sources);
      } else await this.offersByAgent(now, sources);
    } finally {
      this.busy = false;
    }
  }

  private async lead(now: number, sources: PodSources): Promise<void> {
    const open = this.view().ends.filter((e) => isShown(e, now));
    const of = open.map((e) => e.id).sort().join().slice(0, 4000);
    const print = [...of].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7).toString(36);
    const several = new Set(open.map((e) => e.sentinelId)).size > 1;
    if (!several || this.ledger.lead?.of === print || now - this.lastLead < LEAD_EVERY || (this.deps.planUsed?.() ?? 100) > LEAD_PLAN_MOST) return;
    const agent = sources.complete();
    if (!agent) return;
    this.lastLead = now;
    const items = this.deps.items();
    const joined = await leadLook(open.slice(0, 40), (id) => items.find((s) => s.id === id)?.name, agent.complete, this.stopping.signal);
    if (joined && !this.stopping.signal.aborted) this.ledger.setLead({ joined, of: print });
  }

  /** What Beluga can count itself: it costs no agent. */
  private async offers(now: number, sources: PodSources): Promise<void> {
    const signals = await sources.signals();
    if (this.stopping.signal.aborted) return;
    this.asked = signals.asked.length;
    const counted = habitOffers(signals);
    // Your agent's stay in front until its next look.
    const worded = this.ledger.offers.filter((o) => !HABIT.test(o.id));
    const had = this.ledger.offers.filter((o) => HABIT.test(o.id)).map((o) => `${o.id} ${o.because}`).join();
    if (counted.map((o) => `${o.id} ${o.because}`).join() !== had) this.ledger.setOffers([...worded, ...counted], this.ledger.look);
    else this.show();
    await this.offersByAgent(now, sources, signals);
  }

  private async offersByAgent(now: number, sources: PodSources, had?: Signals): Promise<void> {
    if (now - this.lastTry < LOOK_AGAIN || whyNoLook({ ...sources.look(), now, lastAt: this.ledger.look?.at })) return;
    const agent = sources.complete();
    if (!agent) return;
    this.lastTry = now;
    const signals = had ?? (await sources.signals());
    const digest = await sources.digest(signals);
    const material = digestText(digest);
    const got = await offersLook(material, now, agent.complete, this.stopping.signal);
    if (!got || this.stopping.signal.aborted) return;
    const counted = this.ledger.offers.filter((o) => HABIT.test(o.id));
    this.ledger.setOffers([...got, ...counted], { at: now, projects: digest.projects.length, words: Math.round(material.length / 6 / 100) * 100, with: agent.label });
  }
}

/** The ids of what Beluga counted itself; your agent's carry the time of its look. */
const HABIT = /^offer-(?:ci|reviews|catch-up|deps|stale-pulls)$/;
