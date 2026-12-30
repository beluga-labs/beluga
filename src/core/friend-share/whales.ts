import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { JsonFile, readJson } from '../../net/mesh/files.js';
import { redactTokens } from '../../shared/steps.js';
import { teamKeyOk, teamValueOk } from '../../shared/team-env.js';
import { GIVES_BYTES, GIVES_MOST, givable, helps, lackedAfter, lackedIn, markOf, usesIt } from './whale-give.js';
import type { NoticeEvent } from '../notify.js';
import { botChannel } from '../sentinel/bot.js';
import { COVER_HOLD_MS, COVER_SAY_MS, COVER_SKEW_MS, COVER_WAKE_MS, coversNow, sameWork, waitsHere } from '../sentinel/cover.js';
import { Left, Moment, Thought } from '../sentinel/cover-model.js';
import type { WhalePort } from '../sentinel/cover-port.js';
import { inertLine } from '../sentinel/inert.js';
import { MASK_MIN } from '../sentinel/mask.js';
import { blanksIn, cloneOf } from '../sentinel/clone.js';
import { changeWords } from '../sentinel/mend.js';
import { CLAUDE_CHANGED, type Mind, type Run, type RunSummary, type RunTrigger, type Sentinel, capPayload, isLive, sameProject } from '../sentinel/model.js';
import { type Stamps, StampsSchema, WHALE_DEF_MAX, WhaleDefSchema, type WhaleDef, type WhaleField, WHALE_FIELDS, type WhaleNeeds, beforeAfter, changesIn, defOf, differs, mergeWhale, onlyAtHome, readDef, same, stamped, whaleLine, whaleNeeds, wireDef, withFields } from '../sentinel/whale-def.js';
import type { TrustLevel } from '../trust.js';
import { WHALE_CURSOR_MAX, WHALE_PIECES, type WhaleMsg } from './protocol.js';
import { NO_WHALES, type WhaleLacks, type WhaleOffer, type WhaleShare, type WhaleShareVar, type WhaleShares, type WhaleVarAsk, canGiveSees, canGiveWords, lacksAny, lacksWords, offerWords, runningWords, varAskWords } from './whale-model.js';
import { ANSWER_MS, UNANSWERED_MS, type Want, byHand, pressWay, wantNext } from './whale-press.js';
import { keepNumbers, keepRun, packHistory, packRun, piecesOf, readPack } from './whale-pack.js';

/**
 * A whale shared with a friend (docs/sentinel-bots.md, Shared with a friend; docs/security.md). It is one
 * automation for two people. It runs once, at its home: the computer it was shared from. The friend's
 * computer keeps a live copy, marked as the friend's on the whale itself (Sentinel.friend), and runs it
 * while the home is away, never with a variable of its owner but the whale's own.
 *
 * What keeps it safe:
 * - Nothing is there before a person accepts it. Every message is from the one friend of that share, or dropped.
 * - What a computer executes, and with how much power, changes only by its own person's hand or yes
 *   (whale-def.ts whaleLine), unless they trust that friend fully.
 * - By itself it steps in after a goodbye. Only one that looks also does after a silence: "off" and "out of
 *   reach" look the same from here, and two that change something must never both run by a clock.
 * - Run Now is a person's word: with the other computer there it runs on one of the two, else on this one
 *   (whale-press.ts), whatever the whale does.
 * - A variable is asked for by name, only one the whale names. Its value goes after a yes, over the live
 *   link, straight into the whale's own variables. It is in no file of this service, no log, no chat.
 *
 * File: `whales.json` (the shares, offers and questions; never a value).
 */

/** Between your own computers: a friend's message for the one that keeps the share. */
export const WHALE_CHANNEL = 'share.whale';

const TICK_MS = 15_000;
/** One that changes something is run by the friend at most this long after the goodbye: after it, the home may start again without a word from them. */
export const STAND_MS = 24 * 60 * 60_000;
/** The last word of the other computer counts as "it is there" this long. */
const THERE_MS = 3 * 60_000;
const QUIET_AFTER_GOODBYE_MS = 45_000;
const OWED_MAX = 1_000;
const PACK_AGAIN_MS = 60_000;
const LOOK_AGAIN_MS = 5 * 60_000;
/** Lacking something it tried with, it isn't tried here again for so long, unless something changed. */
const STAMP_AHEAD_MS = 7 * 24 * 60 * 60_000;
const APART_KEPT = 30;
/** Apart for less than this, the friend's computer can't have stepped in: a little under what it waits, as theirs counts from another moment. */
const APART_MS = 45_000;
/** A run from there may come so long after. */
const APART_FOR_MS = 14 * 24 * 60 * 60_000;
const LEFT_AN_HOUR = 10;
/** Of a friend's runs taken in; the rest of a long absence comes in the hours after. */
const RUNS_AN_HOUR = 240;
/** After the other computer's run ended, the clock here has so long to see what came due meanwhile. */
const WAITED_MS = 2 * 60_000;
/** The events both computers can watch: the friend's leaves one it couldn't do to the home. */
const EVENTS: ReadonlySet<string> = new Set(['github', 'uptime', 'sentry']);
const STUCK_MS = 6 * 60 * 60_000;
const OFFER_TTL_MS = 14 * 24 * 60 * 60_000;
const OFFERS_FROM_ONE = 5;
const SHARES_MAX = 100;
const ASKS_AN_HOUR = 10;
const PRESSES_AN_HOUR = 20;
const LEFT_MAX = 5;

/** The answers to what it lacks, in its chat. */
const askThem = (name: string): string => `Ask ${name} for It`;
const ADD_IT = 'I’ll Add It';
const leaveIt = (name: string): string => `Leave It to ${name}`;
const LOOK_AGAIN = 'Look Again';

const id = z.string().min(1).max(80);
const Offer = z.object({ id, peer: id, def: WhaleDefSchema, stamps: StampsSchema, at: z.number(), clone: z.literal(true).optional(), gives: z.array(z.string()).optional() });
type Offer = { readonly id: string; readonly peer: string; readonly def: WhaleDef; readonly stamps: Stamps; readonly at: number; readonly clone?: true; readonly gives?: readonly string[] };
const There = z.object({ n: z.number(), seen: z.number(), left: z.number().optional(), alone: z.boolean(), going: z.boolean(), can: z.boolean(), lacks: z.array(z.string()), answers: z.boolean().optional() });
type There = Readonly<z.infer<typeof There>>;
const NOBODY: There = { n: 0, seen: 0, alone: false, going: false, can: false, lacks: [] };
type LeftHere = Readonly<z.infer<typeof Left>>;
const Link = z.object({
  id,
  sid: id,
  peer: id,
  name: z.string(),
  home: z.boolean(),
  state: z.enum(['offered', 'on']),
  newest: WhaleDefSchema,
  stamps: StampsSchema,
  agreed: WhaleDefSchema,
  /** When their change began to wait, and whether you said Not Now to it. */
  waitsAt: z.number().optional(),
  later: z.boolean().optional(),
  theyUse: z.boolean(),
  owed: z.array(id),
  history: z.boolean(),
  they: There,
  gaveAt: z.number().optional(),
  /** At its home: since when this computer was off, asleep or not linked to the friend's. */
  cutAt: z.number().optional(),
  /** The last slot that ran here while it stood in, and that it did. */
  slot: z.number().optional(),
  stood: z.boolean().optional(),
  left: z.array(Left),
  took: z.array(id),
  stuck: z.object({ why: z.string(), at: z.number(), for: z.string() }).optional(),
  toHome: z.boolean().optional(),
  /** The time zone of its home: its times are that one's. */
  tz: z.string().optional(),
  /**
   * At its home: the times this computer and the friend's didn't hear each other, or it gave the whale up.
   * Only what the friend's computer did in one of them counts.
   */
  apart: z.array(z.tuple([z.number(), z.number()])),
  /** At its home: since when it is shared. What it thought before is its owner's alone. */
  sharedAt: z.number().optional(),
  /** At its home: how many events of the last absence the friend's computer left it. */
  leftOf: z.object({ since: z.number(), n: z.number() }).optional(),
  /** Its owner put it to sleep here: only they wake it here. */
  sleeps: z.boolean().optional(),
  /** The names this person gave it, or agreed to: what an agent of theirs is told it is called. */
  names: z.object({ name: z.string(), look: z.string() }),
  /** Variables it was asked about in its chat here, and those that came from the friend. */
  asked: z.array(z.string()),
  given: z.array(z.string()),
  /** Those values' marks: a newer one of the friend's takes the place of theirs, never of this person's own. */
  marks: z.record(z.string(), z.string()).optional(),
  /** At its home: the variables its owner shares with the friend's copy, and those they said no to. By name. */
  grants: z.array(z.string()).optional(),
  refused: z.array(z.string()).optional(),
  /** At the friend's: names its owner said come along. */
  promised: z.array(z.string()).optional(),
});
interface Link extends Omit<z.infer<typeof Link>, 'newest' | 'agreed' | 'stamps'> {
  readonly newest: WhaleDef;
  readonly agreed: WhaleDef;
  readonly stamps: Stamps;
}
const VarAsk = z.object({ id, share: id, variable: z.string(), at: z.number() });
type VarAsk = Readonly<z.infer<typeof VarAsk>>;
/** What this computer asked for: which question, so only its answer counts. */
const MyAsk = z.object({ q: id, share: id, variable: z.string(), at: z.number() });
type MyAsk = Readonly<z.infer<typeof MyAsk>>;
const Saved = z.object({ links: z.array(z.unknown()), offers: z.array(z.unknown()), asks: z.array(z.unknown()), mine: z.array(z.unknown()) });

export interface WhalesDeps {
  /** Where whales.json is; null: in memory (tests). */
  readonly dir: string | null;
  readonly self: () => string;
  readonly port: WhalePort;
  readonly projectRef: (projectId: string) => { readonly name: string; readonly origin?: string } | undefined;
  readonly findProject: (ref: { readonly name: string; readonly origin?: string }) => string | undefined;
  /** The network is up: only then "not a friend" means something. */
  readonly online: () => boolean;
  readonly isFriend: (peer: string) => boolean;
  readonly isLinked: (peer: string) => boolean;
  readonly nameFor: (peer: string) => string;
  readonly trust: (peer: string) => TrustLevel;
  /** Why their Beluga can't take one (undefined: it said it can). */
  readonly cannot: (peer: string, feature?: 'share.whale' | 'share.whale.clone') => string | undefined;
  /** What you are called, to find in a whale you give away (sentinel/clone.ts). */
  readonly names?: () => readonly string[];
  /** `reliable`: it waits for them, in the outbox and their mailbox. → whether it left now. */
  readonly send: (to: string, m: WhaleMsg, opts: { readonly reliable: boolean; readonly key?: string }) => boolean;
  /** To your other computers: one of them may keep the share. */
  readonly pass?: (payload: unknown) => number;
  /** You have other computers, linked now or not. */
  readonly others?: () => boolean;
  readonly vars: { readonly of: (sid: string) => Readonly<Record<string, string>>; readonly set: (sid: string, name: string, value: string | undefined) => void; /** The pod's, which each whale of yours gets too. */ readonly pod?: () => Readonly<Record<string, string>> };
  /** The variables of a project's .env files, which a step may read by itself. */
  readonly projectVars?: (projectId: string) => Readonly<Record<string, string>>;
  /** Of these variables, the ones the project's team shares with that friend already (team/env-share.ts). */
  readonly teamHas?: (projectId: string, peer: string, vars: Readonly<Record<string, string>>) => Promise<readonly string[]>;
  /** Another computer of yours, or a factory, goes on with it while this one is away. */
  readonly elsewhere?: (sid: string) => boolean;
  /** Of these programs, the ones that aren't here; and whether gh is signed in, when it is asked. */
  /** This computer's time zone. */
  readonly tz: () => string;
  readonly look: (needs: Pick<WhaleNeeds, 'programs' | 'github'>) => Promise<{ readonly programs: readonly string[]; readonly github: boolean }>;
  readonly show: (shares: WhaleShares) => void;
  readonly notify: (e: NoticeEvent) => void;
  readonly now?: () => number;
  /** 0: only when asked (tests). */
  readonly tickMs?: number;
  readonly log?: (line: string) => void;
}

/** One version of a definition: what a card showed, so a yes is to that and nothing newer. */
const versionOf = (d: WhaleDef): string => createHash('sha256').update(JSON.stringify(d)).digest('base64url').slice(0, 22);
const namesOf = (d: WhaleDef): Link['names'] => ({ name: d.name, look: d.look.name });
const within = (times: ReadonlyArray<readonly [number, number]>, at: number): boolean => times.some(([from, to]) => at >= from - COVER_SKEW_MS && at <= to + COVER_SKEW_MS);
const withoutLearned = ({ learned: _l, ...s }: Sentinel): Sentinel => s;
const newId = (): string => randomBytes(12).toString('base64url');
const Passed = z.object({ f: z.string().min(1).max(200), m: z.unknown() });

export class Whales {
  private links: readonly Link[] = [];
  private offers: readonly Offer[] = [];
  private asks: readonly VarAsk[] = [];
  private mine: readonly MyAsk[] = [];
  private readonly file: JsonFile | undefined;
  /** Heard from the other computer since this one started or woke, by share. */
  private readonly heard = new Set<string>();
  private readonly said = new Map<string, number>();
  /** Its first word since this computer started, woke or said goodbye: only an answer to that, or a later one, is news from the friend's. */
  private readonly askedAt = new Map<string, number>();
  /** The number of the last word sent, by share: each is later than the one before, two in one millisecond too. */
  private readonly lastN = new Map<string, number>();
  /** What the other side was last sent of a definition, and of what is on its mind. */
  private readonly sentDef = new Map<string, string>();
  private readonly minds = new Map<string, string>();
  private readonly missing = new Map<string, { readonly for: string; readonly at: number; readonly programs: readonly string[]; readonly github: boolean }>();
  private readonly looking = new Set<string>();
  private readonly packs = new Map<string, { readonly pack: string; readonly runs: readonly string[]; readonly history: boolean; readonly at: number }>();
  private readonly coming = new Map<string, { readonly pack: string; readonly parts: Array<string | undefined> }>();
  private readonly pressed = new Map<string, readonly number[]>();
  private readonly askedLately = new Map<string, readonly number[]>();
  private readonly leftLately = new Map<string, readonly number[]>();
  private readonly ranLately = new Map<string, readonly number[]>();
  /** Runs this person pressed for that the other computer does, by share; and when one last came to nothing. */
  private readonly wants = new Map<string, Want>();
  private readonly unanswered = new Map<string, number>();
  /** Whether a run goes here, as the other side last heard it. */
  private readonly saidGoing = new Map<string, boolean>();
  /** At its home: from when to when a run went on the friend's computer. */
  private readonly waited = new Map<string, { readonly from: number; readonly to?: number }>();
  /** The whale this service starts for a person whose wait is over. */
  private taking: string | undefined;
  /** What of its variables the friend's copy was sent, by share and name, and when. */
  private readonly sentVars = new Map<string, { readonly mark: string; readonly at: number }>();
  /** What was looked up with the team, so it is asked once for each lack. */
  private readonly teamAsked = new Map<string, string>();
  private started = 0;
  private until = 0;
  private quietUntil = 0;
  private lastTick = 0;
  private wokeAt = Number.NEGATIVE_INFINITY;
  private standing = '';
  /** This service changes a whale now: it isn't its owner's change. */
  private applying = false;
  private closed = false;
  private shown = '';
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly deps: WhalesDeps) {
    this.file = deps.dir ? new JsonFile(path.join(deps.dir, 'whales.json'), () => ({ links: this.links, offers: this.offers, asks: this.asks, mine: this.mine }), 300) : undefined;
    this.load(deps.dir ? readJson(path.join(deps.dir, 'whales.json')) : undefined);
    const now = this.now();
    this.started = now;
    this.lastTick = now;
    this.until = now + COVER_HOLD_MS;
  }

  start(): void {
    // It was off since about the last word it heard.
    for (const l of this.links) if (l.home && l.state === 'on' && l.they.seen) this.edit(l.id, { cutAt: l.cutAt ?? l.they.seen });
    this.publish();
    this.deps.port.heldChanged();
    const every = this.deps.tickMs ?? TICK_MS;
    if (every > 0) {
      this.timer = setInterval(() => this.tick(), every);
      this.timer.unref?.();
    }
    this.tick();
  }

  stop(): void {
    this.closed = true;
    clearInterval(this.timer);
    this.file?.flush();
    this.deps.show(NO_WHALES);
  }

  /** A friend's identity moved (BLG-1911): the whales you two share go on under the new id. */
  movePeer(from: string, to: string): void {
    const links = this.links.filter((l) => l.peer === from);
    if (!links.length && !this.offers.some((o) => o.peer === from)) return;
    this.links = this.links.map((l) => (l.peer === from ? { ...l, peer: to } : l));
    this.offers = this.offers.map((o) => (o.peer === from ? { ...o, peer: to } : o));
    for (const l of links) {
      const s = this.item(l.sid);
      if (s?.friend?.id === from) this.put({ ...s, friend: { ...s.friend, id: to } });
    }
    this.file?.changed();
    this.publish();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  // ---------------------------------------------------------------- whether it runs here

  /** Its clock and its triggers wait here (SentinelsDeps.held). */
  held(s: Sentinel): boolean {
    const l = this.of(s.id);
    if (s.friend) return !l || this.whyNot(l) !== undefined;
    if (!l || l.state !== 'on') return false;
    // It goes on the friend's computer now: one run at a time, for both.
    if (this.runsThere(l)) return true;
    const now = this.now();
    return waitsHere({ access: s.access, heard: this.heard.has(l.id), gave: l.gaveAt !== undefined && now < l.gaveAt + STAND_MS + COVER_SKEW_MS, going: l.they.going && l.gaveAt !== undefined, lapsed: false, until: this.until, now });
  }

  /** The time zone a friend's whale keeps its times in: its home's. */
  tz = (sid: string): string | undefined => { const l = this.of(sid); return l && !l.home ? l.tz : undefined; };

  /** One that is shared, as an agent working for both is told of it (SentinelsDeps.sharedIn.told). */
  told = (s: Sentinel): Sentinel | undefined => {
    const l = this.of(s.id);
    if (!l) return s.friend ? withoutLearned(s) : undefined;
    const its = withoutLearned(s);
    return this.trusts(l) ? its : { ...its, name: l.names.name, ...(its.bot ? { bot: { ...its.bot, name: l.names.look } } : {}) };
  };

  /** Why a friend's whale can't run on this computer now, in words (SentinelsDeps.sharedIn.stays). */
  stays(s: Sentinel, pressed = false): string | undefined {
    const l = this.of(s.id);
    return l ? (pressed || this.taking === s.id ? this.whyNever(l) : this.whyNot(l)) : `${s.friend?.name ?? 'Your friend'} doesn’t share this whale with you any more`;
  }

  /** Why it can't run here even when a person asks for it, in words. */
  private whyNever(l: Link): string | undefined {
    const barred = this.barred(l);
    if (barred) return barred;
    // What it surely needs. A program is a guess from its text: the run itself says when one isn't here.
    const lacks = this.lacking(l.agreed, this.deps.vars.of(l.sid), undefined);
    if (!lacksAny(lacks)) return undefined;
    const one = lacks.variables.length + lacks.others.length === 1;
    const away = this.there(l) ? '' : `${l.name}’s computer can’t be reached, and to run here I lack something: `;
    return `${away}${lacksWords(lacks)} ${one ? 'is' : 'are'} missing here.${lacks.variables.length ? ` Ask ${l.name} for ${one ? 'it' : 'them'} in Details, under Where I live, or add your own` : ''}`;
  }

  /** What no wait and no press changes. */
  private barred(l: Link): string | undefined {
    const theirs = `${l.name}’s computer`;
    const only = onlyAtHome(l.agreed);
    if (only) return `Only ${theirs} can do this one: it ${only}`;
    if (l.toHome) return `You left this one to ${theirs}. To run it here, turn on “Go on here when theirs is off” in Details, under Where I live`;
    if (!this.deps.online()) return `The Beluga network is off, so ${theirs} can’t say whether it is there`;
    // Said here too, not only when the next look takes the share away.
    if (!this.deps.isFriend(l.peer) || this.deps.trust(l.peer) === 'blocked') return `${l.name} isn’t your friend any more, or you blocked them`;
    return undefined;
  }

  /** Why its clock and its triggers don't run it here now. */
  private whyNot(l: Link): string | undefined {
    const barred = this.barred(l);
    if (barred) return barred;
    const theirs = `${l.name}’s computer`;
    const { they, agreed } = l;
    const now = this.now();
    if (!they.seen || !l.tz) return `${theirs} hasn’t said a word yet since you accepted it`;
    const gone = coversNow(agreed.access, [{ seen: they.seen, ...(they.left !== undefined ? { left: they.left } : {}) }], now, this.started);
    if (!gone) {
      if (they.left === undefined && now - they.seen >= THERE_MS && agreed.access !== 'look') return `${theirs} can’t be reached. This whale changes things, and from here “off” and “out of reach” look the same`;
      return `${theirs} runs this one now`;
    }
    // What a factory of theirs finds comes here only once their computer is back. One that looks doesn't wait for that: a slot both did counts once.
    if (!they.alone && agreed.access !== 'look') return `Another computer of ${l.name}’s goes on with it`;
    if (agreed.access !== 'look' && now - they.left! >= STAND_MS) return `${theirs} has been away for more than a day. What changes something waits for it`;
    const lacks = this.lacks(l);
    if (lacksAny(lacks)) return `${lacksWords(lacks)} ${lacks.variables.length + lacks.others.length === 1 ? 'is' : 'are'} missing here`;
    if (!this.missing.has(l.id)) return 'I look what I need here first';
    if (l.stuck && l.stuck.for === this.stamp(l) && now - l.stuck.at < STUCK_MS) return l.stuck.why;
    return undefined;
  }

  /** What decides whether a try here goes better than the last one. */
  private stamp = (l: Link): string => JSON.stringify([l.agreed.steps, l.agreed.trigger, Object.keys(this.deps.vars.of(l.sid)).sort(), this.missing.get(l.id)?.programs]);

  private lacks(l: Pick<Link, 'id' | 'sid' | 'agreed'>): WhaleLacks {
    return this.lacking(l.agreed, this.deps.vars.of(l.sid), this.missing.get(l.id));
  }

  /** By name only. A variable counts when the whale has it itself: yours are never used. */
  private lacking(def: WhaleDef, own: Readonly<Record<string, string>>, found: { readonly programs: readonly string[]; readonly github: boolean } | undefined): WhaleLacks {
    const needs = whaleNeeds(def);
    return {
      variables: lackedIn(needs, own),
      others: [
        ...needs.projects.filter((p) => !this.deps.findProject(p)).map((p) => `the project ${p.name}`),
        ...(found?.programs ?? []).map((p) => `the program ${p}`),
        ...(found && needs.github && !found.github && !found.programs.includes('gh') ? ['a GitHub sign-in (gh)'] : []),
      ],
    };
  }

  /** Looks for the programs and the sign-in it needs, now and then. */
  private look(key: string, def: WhaleDef): void {
    const needs = whaleNeeds(def);
    const what = JSON.stringify([needs.programs, needs.github]);
    const had = this.missing.get(key);
    if (this.looking.has(key) || (had && had.for === what && this.now() - had.at < LOOK_AGAIN_MS)) return;
    this.looking.add(key);
    void this.deps
      .look(needs)
      .then((found) => void this.missing.set(key, { for: what, at: this.now(), ...found }))
      .catch((err: unknown) => this.deps.log?.(`whales: could not look what is here: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.looking.delete(key);
        if (this.closed) return;
        this.stand();
        this.publish();
      });
  }

  // ---------------------------------------------------------------- offer and accept

  /** Offer one of yours to a friend. Nothing is theirs before they accept. */
  /** `vars`: the variables of yours that go along, by name; each goes once they accepted. */
  share(sid: string, peer: string, vars: readonly string[] = []): void {
    const s = this.item(sid);
    if (!s) throw new Error('That whale is gone');
    if (s.friend) throw new Error(`${s.friend.name} shares this whale with you: they can share it, you can’t pass it on`);
    if (s.from || s.askedBy || s.team) throw new Error('This whale lives on another computer. Move it here first, then share it');
    if (!s.steps.length) throw new Error('Give it a job first, then share it');
    const had = this.of(sid);
    if (had) throw new Error(`You share it with ${had.name} already. Stop that first`);
    if (!this.deps.isFriend(peer)) throw new Error('You can share a whale with a friend only. Add them as a friend first');
    if (this.deps.trust(peer) === 'blocked') throw new Error(`You blocked ${this.deps.nameFor(peer)}`);
    const cannot = this.deps.cannot(peer);
    if (cannot) throw new Error(cannot);
    if (this.links.length >= SHARES_MAX) throw new Error(`Up to ${SHARES_MAX} shared whales: stop one first`);
    const def = this.defHere(s);
    if (this.hasKey(sid, def)) throw new Error('One of its steps has a key written in it. Put the key in a variable of the whale and name it there, like $API_KEY. Then share it');
    if (JSON.stringify(def).length > WHALE_DEF_MAX) throw new Error('Its steps are too long to share');
    const grants = givable(def, this.varsOf(s)).filter((n) => vars.includes(n));
    const link: Link = { id: `wh_${newId()}`, sid, peer, name: this.deps.nameFor(peer), home: true, grants, state: 'offered', newest: def, stamps: {}, agreed: def, theyUse: true, owed: [], history: false, they: NOBODY, left: [], took: [], apart: [], names: namesOf(def), asked: [], given: [], ...(def.paused ? { sleeps: true } : {}) };
    this.links = [...this.links, link];
    this.deps.send(peer, { k: 'whale_offer', id: link.id, def: wireDef(def), stamps: {}, at: this.now(), ...(grants.length ? { gives: grants } : {}) }, { reliable: true, key: `whale:${link.id}` });
    this.changed();
  }

  /** The variables one of yours uses, before you share it with this friend: names, and whether you have each. */
  async shareVars(sid: string, peer: string): Promise<WhaleShareVar[]> {
    const s = this.item(sid);
    if (!s) throw new Error('That whale is gone');
    const def = this.defHere(s);
    const vars = this.varsOf(s);
    const names = givable(def, vars);
    const team = await this.teamHas(s, peer, names, vars);
    return [...names.map((name): WhaleShareVar => ({ name, set: true, ...(team.includes(name) ? { team: true as const } : {}) })), ...lackedIn(whaleNeeds(def), vars).map((name) => ({ name, set: false }))];
  }

  /**
   * Give a friend one like it, theirs alone (sentinel/clone.ts). Nothing links the two: no run, number
   * or word of either reaches the other. `keep`: what was found of yours in its steps that you leave in.
   */
  giveOne(sid: string, peer: string, keep: readonly string[]): void {
    const s = this.item(sid);
    if (!s) throw new Error('That whale is gone');
    if (s.friend) throw new Error(`${s.friend.name} shares this whale with you: they can give it, you can’t pass it on`);
    if (s.from || s.askedBy || s.team) throw new Error('This whale lives on another computer. Move it here first, then share it');
    if (!this.deps.isFriend(peer)) throw new Error('You can share a whale with a friend only. Add them as a friend first');
    if (this.deps.trust(peer) === 'blocked') throw new Error(`You blocked ${this.deps.nameFor(peer)}`);
    const cannot = this.deps.cannot(peer, 'share.whale.clone');
    if (cannot) throw new Error(cannot);
    const { def } = cloneOf(this.defHere(s), this.deps.names?.() ?? [], keep);
    if (!def.steps.length) throw new Error('Nothing in it would work for someone else: its steps use your chats and your people');
    if (this.hasKey(sid, def)) throw new Error('One of its steps has a key written in it. Put the key in a variable of the whale and name it there, like $API_KEY. Then share it');
    if (JSON.stringify(def).length > WHALE_DEF_MAX) throw new Error('Its steps are too long to share');
    const id = `wh_${newId()}`;
    this.deps.send(peer, { k: 'whale_clone', id, def: wireDef(def), at: this.now() }, { reliable: true, key: `whale:${id}` });
  }

  private onOffer(from: string, m: Extract<WhaleMsg, { k: 'whale_offer' | 'whale_clone' }>): void {
    const now = this.now();
    if (now - m.at > OFFER_TTL_MS || this.byId(m.id) || this.offers.some((o) => o.id === m.id)) return;
    if (this.offers.filter((o) => o.peer === from).length >= OFFERS_FROM_ONE || this.links.length >= SHARES_MAX) return;
    const offer: Offer = { id: m.id, peer: from, def: readDef(m.def), at: now, ...(m.k === 'whale_clone' ? { stamps: {}, clone: true as const } : { stamps: m.stamps as Stamps, ...(m.gives?.length ? { gives: m.gives } : {}) }) };
    this.offers = [...this.offers, offer];
    this.look(offer.id, offer.def);
    const view = { name: this.deps.nameFor(from), def: offer.def, ...(offer.clone ? { clone: true as const } : {}) };
    this.deps.notify({ kind: 'needsYou', tag: 'invited', title: offerWords(view), body: 'See what it does, then accept or decline.', need: `whale-offer:${offer.id}`, key: `whale-offer:${offer.id}` });
    this.changed();
  }

  /** Your answer to an offer → the whale here, when you accepted. `seen`: the version the card showed; only that one is taken. */
  answer(offerId: string, yes: boolean, seen: string): { readonly sentinelId?: string } {
    const offer = this.offers.find((o) => o.id === offerId);
    if (!offer) throw new Error('That offer isn’t here any more');
    if (yes && seen !== versionOf(offer.def)) throw new Error('The offer changed since you looked. Look at it again, then answer');
    const name = this.deps.nameFor(offer.peer);
    if (yes && (!this.deps.isFriend(offer.peer) || this.deps.trust(offer.peer) === 'blocked')) {
      this.offers = this.offers.filter((o) => o !== offer);
      this.changed();
      throw new Error(`${name} isn’t your friend any more, or you blocked them. Nothing was taken`);
    }
    if (yes && this.deps.port.items().length >= 200) throw new Error('Up to 200 whales: delete one you don’t need first');
    this.offers = this.offers.filter((o) => o !== offer);
    if (offer.clone) return this.mineNow(offer, yes, name);
    this.deps.send(offer.peer, { k: 'whale_answer', id: offer.id, yes }, { reliable: true });
    if (!yes) {
      this.changed();
      return {};
    }
    const now = this.now();
    const sid = `sn_${randomBytes(6).toString('hex')}`;
    // Its id here is made here: theirs could be one of yours.
    const link: Link = { id: offer.id, sid, peer: offer.peer, name, home: false, state: 'on', newest: offer.def, stamps: offer.stamps, agreed: offer.def, theyUse: true, owed: [], history: false, they: NOBODY, left: [], took: [], apart: [], names: namesOf(offer.def), asked: [], given: [], ...(offer.gives ? { promised: [...offer.gives] } : {}) };
    this.links = [...this.links, link];
    const item: Sentinel = { id: sid, name: offer.def.name, icon: offer.def.icon, friend: { id: offer.peer, name }, trigger: offer.def.trigger, steps: [], access: 'look', limits: offer.def.limits, notify: 'mac', paused: true, failures: 0, remember: 90, lastScheduledAt: now, createdAt: now, updatedAt: now };
    this.put(this.with(item, offer.def));
    this.say(link, `Hi, I’m ${offer.def.look.name}. ${name} shares me with you. What I find comes to both of you, and this chat is only yours.`);
    this.look(link.id, link.agreed);
    // Its home hears at once what it lacks here, and sends what it shares.
    this.beat(this.byId(link.id)!, true);
    this.changed();
    // Your yes is on disk with the whale: a quit in this moment loses neither.
    this.deps.port.flush();
    this.file?.flush();
    return { sentinelId: sid };
  }

  /** One a friend gave you to be yours: from here on it is like any you made, asleep until you wake it. */
  private mineNow(offer: Offer, yes: boolean, name: string): { readonly sentinelId?: string } {
    this.changed();
    if (!yes) return {};
    const { def } = offer;
    const now = this.now();
    // The same id on each computer of yours that says yes: they come to one whale, not two.
    const sid = `sn_${createHash('sha256').update(offer.id).digest('hex').slice(0, 12)}`;
    if (this.item(sid)) return { sentinelId: sid };
    const item: Sentinel = { id: sid, name: def.name, icon: def.icon, bot: { ...def.look, thinks: 'calm' }, trigger: def.trigger, steps: [], access: def.access, limits: def.limits, notify: 'mac', paused: true, failures: 0, remember: 90, lastScheduledAt: now, createdAt: now, updatedAt: now };
    this.put(this.with(item, { ...def, paused: true }));
    const lacks = this.lacking(def, {}, undefined);
    const needs = [...blanksIn(def), ...lacks.variables.map((v) => `the variable ${v}`), ...lacks.others, ...cloneOf(def, []).files.map((f) => `the file ${f}`)];
    this.say({ sid }, `Hi, I’m ${def.look.name}, and I’m yours alone. ${name} gave me my job. I use your accounts, and ${name} never sees what I find.${needs.length ? ` Before you wake me, I need this from you:\n\n${needs.map((n) => `- ${n}`).join('\n')}\n\nTell me here, and I put it in my steps.` : ' Wake me when you want me to start.'}`);
    return { sentinelId: sid };
  }

  private onAnswer(from: string, m: Extract<WhaleMsg, { k: 'whale_answer' }>): void {
    const l = this.from(from, m.id);
    if (!l || !l.home || l.state !== 'offered') return;
    if (!m.yes) {
      this.links = this.links.filter((x) => x !== l);
      this.deps.notify({ kind: 'people', title: `${l.name} said no to ${l.newest.look.name}`, body: 'It stays with you alone.', key: `whale-no:${l.id}` });
      return this.changed();
    }
    this.heard.add(l.id);
    // What it found before was for one person alone, and may have been said with what it knows about them: only its numbers go.
    this.edit(l.id, { state: 'on', owed: [], sharedAt: this.now() });
    this.say(l, `${l.name} has me too now. We share what I find. What you and I say here stays between us.`);
    this.deps.notify({ kind: 'people', tag: 'joined', title: `${l.name} accepted ${l.newest.look.name}`, body: 'You both get what it finds.', key: `whale-yes:${l.id}`, channel: botChannel(l.sid) });
    this.beat(this.byId(l.id)!);
  }

  // ---------------------------------------------------------------- one definition for both

  /** Its shared part as it is here. A project that is the same one keeps the name both know it by. */
  private defHere(s: Sentinel, agreed?: WhaleDef): WhaleDef {
    const here = s.away ?? (s.projectId ? this.deps.projectRef(s.projectId) : undefined);
    const known = agreed?.project;
    const project = known && here && (sameProject(known, here) || this.deps.findProject(known) === s.projectId) ? known : here;
    return defOf(s, project);
  }

  /** A whale as this definition has it; what is this person's own (its chat, how it reaches them, what it knows) stays. */
  private with(s: Sentinel, d: WhaleDef): Sentinel {
    const { projectId: _p, away: _a, pausedWhy, ...rest } = s;
    const projectId = d.project && this.deps.findProject(d.project);
    // What both share of who it is comes from the definition; any other choice about it, one added later too, is this person's.
    const { wears: _w, manner: _m, ...own } = s.bot ?? {};
    const retimed = !same(s.trigger, d.trigger) || (s.paused && !d.paused);
    return {
      ...rest,
      name: d.name,
      icon: d.icon,
      bot: { ...own, ...d.look },
      ...(projectId ? { projectId } : d.project ? { away: d.project } : {}),
      trigger: d.trigger,
      steps: d.steps,
      access: d.access,
      limits: d.limits,
      paused: d.paused,
      ...(d.paused && pausedWhy ? { pausedWhy } : {}),
      ...(s.paused && !d.paused ? { failures: 0 } : {}),
      ...(retimed ? { lastScheduledAt: this.now() } : {}),
      updatedAt: this.now(),
    };
  }

  /** You (or it, mending itself) changed whales here: what is shared of them goes to the other side. */
  onLocal(ids: readonly string[]): void {
    if (this.applying || this.closed) return;
    for (const sid of ids) {
      const l = this.of(sid);
      const s = this.item(sid);
      if (!l || !s) continue;
      let here: WhaleDef;
      try {
        here = this.defHere(s, l.agreed);
      } catch {
        // Without a step for a moment, or one that can't be sent as it is: the friend goes on with what they have.
        continue;
      }
      // Yours to wake, however the rest of the change goes: also one your agent changed with nobody watching, that waits for you to look.
      if (here.paused !== l.agreed.paused || s.pausedWhy === CLAUDE_CHANGED) this.edit(l.id, { sleeps: here.paused || undefined });
      const fields = differs(here, l.agreed);
      if (!fields.length) continue;
      if (this.hasKey(sid, here, fields)) {
        this.say(l, `That change has a key written in it, so I didn’t send it to ${l.name}. Put the key in a variable of mine and name it there, like $API_KEY.`);
        continue;
      }
      // What the friend changed there and you hadn't said yes to is replaced by yours: said, never lost in silence.
      const gone = fields.filter((f) => !same(l.newest[f], l.agreed[f]) && !same(l.newest[f], here[f]));
      const lost = gone.length ? changesIn(l.agreed, withFields(l.agreed, l.newest, gone)) : [];
      this.edit(l.id, { newest: withFields(l.newest, here, fields), agreed: withFields(l.agreed, here, fields), stamps: stamped(l.stamps, fields, this.deps.self(), this.now()), theyUse: false, names: { name: fields.includes('name') ? here.name : l.names.name, look: fields.includes('look') ? here.look.name : l.names.look } });
      if (lost.length) this.say(l, `Your change counts now. ${l.name} wanted to change ${changeWords(lost)}: that is gone.`);
      this.settle(l.id);
    }
  }

  private onDef(from: string, m: Extract<WhaleMsg, { k: 'whale_def' }>): void {
    const l = this.from(from, m.id);
    if (!l || l.state !== 'on') return;
    // A clock can be wrong by some; a stamp from years ahead would keep every later change out.
    if (Object.values(m.stamps).some((x) => x && x.at > this.now() + STAMP_AHEAD_MS)) return;
    const theirs = { def: readDef(m.def), stamps: m.stamps as Stamps };
    const merged = mergeWhale({ def: l.newest, stamps: l.stamps }, theirs);
    this.edit(l.id, { newest: merged.def, stamps: merged.stamps, theyUse: m.uses && !merged.ahead });
    if (merged.took.length && !same(merged.def, l.newest)) this.tellChange(l, merged.def, merged.over);
    this.settle(l.id);
  }

  /** One short line in this person's chat, and the card when it waits for them. */
  private tellChange(l: Link, next: WhaleDef, over: readonly WhaleField[]): void {
    const changed = changesIn(l.newest, next);
    const { waits } = whaleLine(l.agreed, next, this.trusts(l), l.sleeps);
    const lost = over.length ? changesIn(next, withFields(next, l.newest, over)) : [];
    const both = lost.length ? ` You changed it at the same time. ${l.name}’s change is the later one, so it counts. Yours was: ${changeWords(lost)}.` : '';
    this.say(l, `${l.name} changed ${changeWords(changed)}.${both}${waits.length ? ` On your computer ${changeWords(waits)} stays as before until you tap Use It.` : ''}`);
    if (!waits.length) return;
    this.edit(l.id, { waitsAt: this.now(), later: false });
    this.deps.notify({ kind: 'needsYou', tag: 'question', title: `${l.name} changed ${next.look.name}`, body: `It waits for your yes: ${changeWords(waits)}.`, need: `whale-change:${l.id}`, key: `whale-change:${l.id}:${this.now()}`, channel: botChannel(l.sid) });
  }

  /** This computer goes by what its owner agreed to, or by all of it; then the other side hears how it stands. */
  private settle(shareId: string): void {
    const l = this.byId(shareId);
    if (!l) return;
    const { use, waits } = whaleLine(l.agreed, l.newest, this.trusts(l), l.sleeps);
    const s = this.item(l.sid);
    if (s && !same(use, l.agreed)) this.put(this.with(s, use), same(use.trigger, l.agreed.trigger) ? undefined : { value: undefined });
    this.edit(l.id, { agreed: use, ...(waits.length ? {} : { waitsAt: undefined, later: undefined }) });
    this.sendDef(this.byId(l.id)!);
    this.look(l.id, use);
    this.changed();
  }

  private sendDef(l: Link): void {
    if (l.state !== 'on') return;
    const uses = same(l.agreed, l.newest);
    const what = JSON.stringify([l.stamps, uses]);
    if (this.sentDef.get(l.id) === what) return;
    this.sentDef.set(l.id, what);
    this.deps.send(l.peer, { k: 'whale_def', id: l.id, def: wireDef(l.newest), stamps: l.stamps, uses }, { reliable: true, key: `whale_def:${l.id}` });
  }

  /** Their change that waits for you: use it, or not now. `seen`: the version the card showed. */
  use(sid: string, yes: boolean, seen: string): void {
    const l = this.need(sid);
    if (same(l.agreed, l.newest)) throw new Error('There is nothing to say yes to any more');
    if (!yes) {
      this.edit(l.id, { later: true });
      return this.changed();
    }
    if (seen !== versionOf(l.newest)) throw new Error(`${l.name} changed it again since you looked. Look at it as it is now, then say yes`);
    const s = this.item(sid);
    if (s) this.put(this.with(s, l.newest), { value: undefined });
    this.edit(l.id, { agreed: l.newest, sleeps: undefined, names: namesOf(l.newest), waitsAt: undefined, later: undefined, stuck: undefined });
    this.say(l, `I go by ${l.name}’s change now.`);
    this.settle(l.id);
  }

  // ---------------------------------------------------------------- who is there, and who steps in

  /** Each few seconds: says this computer is there, hands over what is owed, and looks who may run what. */
  tick(): void {
    if (this.closed) return;
    const now = this.now();
    // A long gap: it slept, and the friend's computer may have run what is due.
    if (now - this.lastTick > 4 * TICK_MS) {
      this.wokeAt = now;
      this.heard.clear();
      this.askedAt.clear();
      this.waited.clear();
      this.until = now + COVER_WAKE_MS + COVER_HOLD_MS;
      this.quietUntil = now + COVER_WAKE_MS;
      // A silence from while this computer slept says nothing about the other one.
      this.started = now;
      for (const l of this.links) if (l.home && l.state === 'on') this.edit(l.id, { cutAt: l.cutAt ?? this.lastTick });
    }
    this.lastTick = now;
    for (const l of this.links) if (l.home && l.state === 'on' && l.cutAt === undefined && !this.deps.isLinked(l.peer)) this.edit(l.id, { cutAt: now });
    this.sweep();
    // You trust them fully since: what waited counts.
    for (const l of this.links) if (l.state === 'on' && this.trusts(l) && !same(l.agreed, l.newest)) this.settle(l.id);
    if (now >= this.quietUntil) for (const l of this.links) if (l.state === 'on') this.beat(l);
    for (const l of this.links) if (!l.home) this.look(l.id, l.agreed);
    for (const o of this.offers) this.look(o.id, o.def);
    for (const l of this.links) this.wanted(l);
    this.stand();
    this.publish();
  }

  /** The friend's computer is linked: it hears of this one at once. */
  linked(peer: string): void {
    if (this.now() < this.quietUntil) return;
    for (const l of this.links) if (l.peer === peer && l.state === 'on') this.beat(l, true);
  }

  private beat(l: Link, soon = false): void {
    if (!this.deps.isLinked(l.peer)) return;
    const last = this.said.get(l.id) ?? Number.NEGATIVE_INFINITY;
    const waits = l.home && !this.heard.has(l.id);
    if (soon || waits || (l.they.left !== undefined && l.home) || l.left.length || l.took.length || l.they.going || this.saidGoing.get(l.id) !== this.deps.port.going(l.sid) || this.now() - last >= COVER_SAY_MS) this.sayHere(l, 'here');
    this.sendDef(l);
    this.sendMind(l);
    this.giveVars(l);
    this.handOver(l);
  }

  private sayHere(l: Link, state: 'here' | 'leaves', reliable = false, wont?: { readonly q: string; readonly why: string }): boolean {
    const now = this.now();
    const s = this.item(l.sid);
    if (!s) return false;
    this.said.set(l.id, now);
    const n = Math.max(now, (this.lastN.get(l.id) ?? 0) + 1);
    this.lastN.set(l.id, n);
    const cursor = this.deps.port.cursor(l.sid);
    const fits = cursor !== undefined && (JSON.stringify(cursor) ?? '').length <= WHALE_CURSOR_MAX;
    const slot = l.home ? s.lastScheduledAt : l.slot;
    const why = l.home ? undefined : this.lacks(l);
    if (l.home && state === 'here' && !this.askedAt.has(l.id)) this.askedAt.set(l.id, n);
    const going = state === 'here' && this.deps.port.going(l.sid);
    const msg: WhaleMsg = {
      k: 'whale_here',
      id: l.id,
      // Later than any before, also after a restart.
      n,
      state,
      ...(l.home && !this.heard.has(l.id) && state === 'here' ? { asks: true } : {}),
      // Just awake it may sleep again without a word, and the friend's side can't know: said, so nobody steps in by silence alone too soon.
      ...(l.home ? { alone: !(this.deps.elsewhere?.(l.sid) ?? false) } : { can: !onlyAtHome(l.agreed) && !l.toHome && !lacksAny(why), lacks: [...(why?.variables ?? []), ...(why?.others ?? [])].slice(0, 20) }),
      ...(l.home ? { tz: this.deps.tz() } : { saw: l.they.n }),
      // Beluga closes, or the computer sleeps: the run doesn't go on.
      going,
      answers: true,
      ...(wont ? { wont } : {}),
      ...(slot !== undefined && slot >= 0 ? { slot: Math.floor(slot) } : {}),
      ...(fits && (l.home || l.stood) ? { cursor } : {}),
      ...(l.stood ? { stood: true } : {}),
      ...(l.left.length ? { left: [...l.left] } : {}),
      ...(l.took.length ? { took: [...l.took] } : {}),
    };
    const went = this.deps.send(l.peer, msg, { reliable, ...(reliable ? { key: `whale_here:${l.id}` } : {}) });
    if (went) this.saidGoing.set(l.id, going);
    if (went && l.took.length) this.edit(l.id, { took: [] });
    return went;
  }

  private onHere(from: string, m: Extract<WhaleMsg, { k: 'whale_here' }>): void {
    const l = this.from(from, m.id);
    // One from before the last, late out of a mailbox, says nothing any more.
    if (!l || l.state !== 'on' || m.n <= l.they.n) return;
    const now = this.now();
    // A goodbye counts from when it was said: one that waited in a mailbox is no new one.
    const they: There = { n: m.n, seen: now, ...(m.state === 'leaves' ? { left: Math.min(now, m.n) } : {}), alone: m.alone ?? false, going: m.going ?? false, can: m.can ?? false, lacks: m.lacks ?? [], ...(m.answers ? { answers: true } : {}) };
    if (l.home && they.going !== l.they.going) this.waited.set(l.sid, they.going ? { from: now } : { from: this.waited.get(l.sid)?.from ?? now, to: now });
    if (l.home) this.hearFriend(l, m, they);
    else this.hearHome(l, m, they);
    this.answered(l, m);
    if (l.home) this.giveVars(this.byId(l.id)!);
    if (l.home) this.offerVars(this.byId(l.id)!);
    this.stand();
    this.changed();
  }

  /** The friend's computer spoke: how far it came while this one was away, before anything starts here. */
  private hearFriend(l: Link, m: Extract<WhaleMsg, { k: 'whale_here' }>, they: There): void {
    const now = this.now();
    const s = this.item(l.sid);
    // The two didn't hear each other for a while: only what the friend's computer did in that time counts.
    // As this computer knows it, never by their silence. One that changes something is only theirs once it was given.
    const since = l.agreed.access === 'look' ? (l.gaveAt ?? l.cutAt) : l.gaveAt;
    const gap = since !== undefined && now - since >= APART_MS;
    // Said before it heard that this computer is back: it may start something yet. Its answer to that comes.
    const asked = this.askedAt.get(l.id);
    // What they say of themselves counts; since when they are heard again doesn't, yet.
    if (asked === undefined || (m.saw ?? 0) < asked || (m.saw ?? 0) > (this.lastN.get(l.id) ?? 0)) return this.edit(l.id, { they: { ...they, seen: l.they.seen } });
    if (s && gap && m.stood) {
      const slot = m.slot !== undefined && m.slot > (s.lastScheduledAt ?? 0) && m.slot <= now + COVER_SKEW_MS ? m.slot : undefined;
      if (slot !== undefined || m.cursor !== undefined) this.put(slot !== undefined ? { ...s, lastScheduledAt: slot } : s, m.cursor !== undefined ? { value: m.cursor } : undefined);
    }
    const apart = gap ? [...l.apart.filter(([, to]) => now - to < APART_FOR_MS), [since, now] as [number, number]].slice(-APART_KEPT) : l.apart;
    // Its own kind of event, seen in that time, and only so many: this computer runs its own steps for it.
    // Five for one absence at most, however long they say something still goes on there.
    const had = l.leftOf && l.leftOf.since === since ? l.leftOf.n : 0;
    const left = !gap || !EVENTS.has(l.agreed.trigger.kind) ? [] : (m.left ?? []).filter((x) => !l.took.includes(x.id) && x.by === 'event' && x.trigger.kind === l.agreed.trigger.kind && within([[since!, now]], x.at) && this.few(this.leftLately, l.id, LEFT_AN_HOUR)).slice(0, Math.max(0, LEFT_MAX - had));
    this.heard.add(l.id);
    this.edit(l.id, { ...(left.length ? { leftOf: { since: since!, n: had + left.length } } : {}), they, apart, cutAt: undefined, took: [...l.took, ...left.map((x) => x.id)].slice(-50), ...(they.going ? {} : { gaveAt: undefined }) });
    // What it couldn't do there, this computer does.
    for (const x of left) this.doLeft(l.sid, x);
  }

  private hearHome(l: Link, m: Extract<WhaleMsg, { k: 'whale_here' }>, they: There): void {
    const s = this.item(l.sid);
    const now = this.now();
    const slot = s && m.slot !== undefined && m.slot > (s.lastScheduledAt ?? 0) && m.slot <= now + COVER_SKEW_MS ? m.slot : undefined;
    const cursor = m.cursor !== undefined && !same(m.cursor, this.deps.port.cursor(l.sid)) ? { value: m.cursor } : undefined;
    // While it stood in, its own clock and triggers are further: the home takes them from the answer below.
    if (s && !l.stood && (slot !== undefined || cursor)) this.put(slot !== undefined ? { ...s, lastScheduledAt: slot } : s, cursor);
    const took = new Set(m.took ?? []);
    this.edit(l.id, { they, left: l.left.filter((x) => !took.has(x.id)), ...(m.tz ? { tz: m.tz } : {}) });
    const after = this.byId(l.id)!;
    if (m.state === 'here' && (m.asks || l.stood)) {
      this.stand();
      this.sayHere(after, 'here');
      // What it did goes now, also what the home couldn't take before this answer.
      this.packs.delete(l.id);
      // It has heard how far this one came: from here on the home's word is the last.
      if (!this.deps.port.going(l.sid) && this.byId(l.id)) this.edit(l.id, { stood: undefined });
    }
    this.handOver(this.byId(l.id)!);
  }

  private doLeft(sid: string, x: LeftHere): void {
    try {
      if (this.item(sid)?.paused === false && x.trigger.slot === undefined) this.deps.port.start(sid, 'event', x.trigger as unknown as RunTrigger);
    } catch {
      // Paused or deleted meanwhile.
    }
  }

  /** This computer sleeps or quits. Its whales go to the friends' computers that can take them; the others' are given back. */
  goodbye(): void {
    const now = this.now();
    for (const l of this.links) {
      if (l.state !== 'on' || this.item(l.sid)?.paused !== false) continue;
      if (!l.home) {
        // Whatever this one did, it does no more: their computer needn't wait for it.
        if (l.stood || l.they.left !== undefined || this.deps.port.going(l.sid)) this.sayHere(l, 'leaves', true);
        continue;
      }
      const there = this.deps.isLinked(l.peer) && this.heard.has(l.id) && now - l.they.seen < THERE_MS && l.they.left === undefined;
      if (!there || !l.they.can) continue;
      // Given up before it is said: whatever comes of the message, one that changes something waits for their word.
      this.edit(l.id, { gaveAt: now });
      if (!this.sayHere(this.byId(l.id)!, 'leaves')) this.edit(l.id, { gaveAt: undefined });
      this.heard.delete(l.id);
      this.askedAt.delete(l.id);
    }
    this.until = now + COVER_HOLD_MS;
    this.quietUntil = now + QUIET_AFTER_GOODBYE_MS;
    this.deps.port.heldChanged();
    this.file?.flush();
  }

  /** The whales that run here now, of the friends' ones: their clocks and triggers start, or stop. */
  private stand(): void {
    const on = this.links.filter((l) => !l.home && this.whyNot(l) === undefined);
    for (const l of on) if (!l.stood) this.edit(l.id, { stood: true });
    const now = JSON.stringify([on.map((l) => l.id), this.links.filter((l) => l.home).map((l) => { const s = this.item(l.sid); return s && this.held(s); })]);
    if (now === this.standing) return;
    this.standing = now;
    this.deps.port.heldChanged();
  }

  /** The other computer is linked, and was heard a moment ago. */
  private there = (l: Link): boolean => l.they.left === undefined && this.deps.isLinked(l.peer) && this.now() - l.they.seen < THERE_MS;
  /** A run of it goes on the other computer now. */
  private runsThere = (l: Link): boolean => l.they.going && this.there(l);

  /** Run Now: the other computer runs it already, or was asked to → what to say. Undefined: it runs here. */
  press(sid: string): string | undefined {
    const l = this.of(sid);
    if (!l || l.state !== 'on' || this.deps.port.going(sid)) return undefined;
    const now = this.now();
    const way = pressWay({ home: l.home, runsThere: this.runsThere(l), there: this.there(l), unanswered: now - (this.unanswered.get(l.id) ?? Number.NEGATIVE_INFINITY) < UNANSWERED_MS });
    if (way === 'here') return undefined;
    const q = newId();
    if (way === 'ask' && !this.deps.send(l.peer, { k: 'whale_run', id: l.id, q }, { reliable: false })) return undefined;
    this.wants.set(l.id, { at: now, q, going: way === 'wait', sign: now, answers: l.they.answers === true });
    if (way === 'ask' && this.deps.tickMs !== 0) setTimeout(() => {
      const still = this.closed ? undefined : this.byId(l.id);
      if (still) this.wanted(still);
    }, ANSWER_MS + 50).unref?.();
    return way === 'wait' ? `${runningWords(l)}. You get what it finds` : `Asked ${l.name}’s computer to run it`;
  }

  /** What the other computer said about the run this person waits for. */
  private answered(l: Link, m: Extract<WhaleMsg, { k: 'whale_here' }>): void {
    const w = this.wants.get(l.id);
    if (!w) return;
    if (m.wont?.q === w.q) {
      this.wants.delete(l.id);
      return this.say(l, `${l.name}’s computer didn’t run me: ${inertLine(m.wont.why)}.`);
    }
    if (m.state === 'leaves') return void this.wants.set(l.id, { ...w, left: true });
    if (m.going) return void this.wants.set(l.id, { ...w, going: true, sign: this.now() });
    // It ended there: what it found is on its way.
    if (w.going) this.wants.delete(l.id);
  }

  /** The wait for the other computer is over: this one does it, or says why it doesn't by itself. */
  private wanted(l: Link): void {
    const w = this.wants.get(l.id);
    const next = w && wantNext(w, l.agreed.access, this.now());
    if (!next || next === 'wait') return;
    this.wants.delete(l.id);
    // It may have been heard as running there until now: here that is over.
    this.edit(l.id, { they: { ...l.they, going: false } });
    this.unanswered.set(l.id, this.now());
    const silent = `${l.name}’s computer ${w.going ? 'went silent before my run was done' : 'didn’t answer'}`;
    if (next === 'tell') return this.say(l, `${silent}. I change things, ${w.going ? 'and it may have done some of it' : 'and it may still have heard you'}, so I don’t start by myself. Press Run Now again to run me here.`);
    this.taking = l.sid;
    try {
      this.deps.port.start(l.sid, 'you', { kind: 'manual', summary: `You pressed Run. ${silent}, so this one does it` });
      this.say(l, `${silent}, so I run here now.`);
    } catch (err) {
      this.say(l, `${silent}. I can’t run here: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.taking = undefined;
    }
  }

  /** At its home: since when its clock waited for a run on the friend's computer (SentinelsDeps.sharedIn.waitedSince). */
  waitedSince(sid: string): number | undefined {
    const w = this.waited.get(sid);
    const l = w && this.of(sid);
    if (!w || !l) return undefined;
    const to = w.to ?? (this.runsThere(l) ? undefined : this.now());
    if (to !== w.to) this.waited.set(sid, { from: w.from, ...(to !== undefined ? { to } : {}) });
    if (to === undefined || this.now() - to < WAITED_MS) return w.from;
    this.waited.delete(sid);
    return undefined;
  }

  /** A run of one started, went on or ended here: the other side hears at once whether one goes. */
  moved(sid: string): void {
    const l = this.of(sid);
    if (!l || this.closed || l.state !== 'on' || (this.saidGoing.get(l.id) ?? false) === this.deps.port.going(sid) || !this.deps.isLinked(l.peer)) return;
    this.sayHere(l, 'here');
  }

  private onRun(from: string, m: Extract<WhaleMsg, { k: 'whale_run' }>): void {
    const l = this.from(from, m.id);
    if (!l?.home || l.state !== 'on') return;
    // One goes already: they wait for that one.
    const why = this.deps.port.going(l.sid) ? undefined : this.startFor(l);
    this.sayHere(l, 'here', false, why !== undefined && m.q ? { q: m.q, why: why.slice(0, 300) } : undefined);
  }

  /** The friend pressed Run → why it doesn't start, if it doesn't. */
  private startFor(l: Link): string | undefined {
    if (!this.few(this.pressed, l.id, PRESSES_AN_HOUR)) return 'it was asked too often in the last hour';
    try {
      // As an event is: it doesn't run a paused one, and its runs per day count.
      const run = this.deps.port.start(l.sid, 'event', { kind: 'manual', summary: `${l.name} pressed Run` });
      return run.state === 'skipped' ? run.headline.replace(/^Skipped: /, '') : undefined;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  // ---------------------------------------------------------------- what it did goes to both

  /** A run of one ended here (Sentinels.onRunEnd). */
  ran(s: Sentinel, run: Run | RunSummary): void {
    const l = this.of(s.id);
    if (!l || l.state !== 'on' || !this.goes(run)) return;
    this.edit(l.id, { owed: [...l.owed.filter((x) => x !== run.id), run.id].slice(-OWED_MAX), stuck: undefined, ...(!l.home && run.trigger.slot !== undefined ? { slot: Math.max(l.slot ?? 0, run.trigger.slot) } : {}), ...(l.home || byHand(run) ? {} : { stood: true }) });
    queueMicrotask(() => {
      const now = this.byId(l.id);
      if (now && !this.closed) this.beat(now, true);
    });
    this.changed();
  }

  /** Runs that ended on another computer of yours, or on a factory that covers for it, came into the history here: the friend gets them too. */
  adopted(runs: readonly RunSummary[]): void {
    for (const l of this.links) {
      if (!l.home || l.state !== 'on') continue;
      const more = runs.filter((r) => r.sentinelId === l.sid && this.goes(r) && r.startedAt >= (l.sharedAt ?? Infinity) && !l.owed.includes(r.id)).map((r) => r.id);
      if (!more.length) continue;
      this.edit(l.id, { owed: [...l.owed, ...more].slice(-OWED_MAX) });
      this.handOver(this.byId(l.id)!);
    }
  }

  private goes = (r: Pick<RunSummary, 'state' | 'ranBy'>): boolean => !r.ranBy && !isLive(r.state) && r.state !== 'skipped';

  /** A run here stopped for lack of something, or of a yes nobody was there to give: its home does it. */
  lacked(s: Sentinel, run: Run, why: string): void {
    const l = this.of(s.id);
    if (!l || l.home) return;
    const { payload: raw, ...trigger } = run.trigger;
    const payload = capPayload(raw);
    // A slot is the home's clock's to catch up: it isn't said to have run.
    const left = run.trigger.slot === undefined && run.by === 'event' ? [Left.parse({ id: `lf_${newId()}`, by: run.by, why: why.slice(0, 400), at: Math.floor(run.startedAt), trigger: { ...trigger, ...(payload !== undefined ? { payload } : {}) } })] : [];
    this.edit(l.id, { left: [...l.left, ...left].slice(-LEFT_MAX), stuck: { why: why.slice(0, 400), at: this.now(), for: this.stamp(l) } });
    this.missing.delete(l.id);
    this.say(l, `I couldn’t do it here: ${why}. ${byHand(run) ? 'Nothing was counted as a failure' : `${l.name}’s computer does it when it is back`}.`);
    this.changed();
  }

  /** The next thing it owes, in pieces; the one after it once this one is taken. */
  private handOver(l: Link): void {
    const now = this.now();
    const going = this.packs.get(l.id);
    if ((going && now - going.at < PACK_AGAIN_MS) || !this.deps.isLinked(l.peer)) return;
    const { port } = this.deps;
    const secrets = this.secrets(l.sid);
    const pack = newId();
    const send = (text: string, runs: readonly string[], history: boolean): void => {
      const pieces = piecesOf(text);
      if (pieces.length > WHALE_PIECES) return this.taken(l.id, runs, history);
      this.packs.set(l.id, { pack, runs, history, at: now });
      for (const [i, data] of pieces.entries()) if (!this.deps.send(l.peer, { k: 'whale_part', id: l.id, pack, i, of: pieces.length, data }, { reliable: false })) return void this.packs.delete(l.id);
    };
    if (l.home && !l.history) {
      const text = packHistory(port, l.sid, secrets);
      if (text) return send(text, [], true);
      this.edit(l.id, { history: true });
    }
    const run = l.owed.map((x) => port.runsOf(l.sid).find((r) => r.id === x)).find(Boolean);
    if (run) return send(packRun(port, run, secrets), [run.id], false);
    if (l.owed.length) this.edit(l.id, { owed: [] });
  }

  private taken(shareId: string, runs: readonly string[], history: boolean): void {
    this.packs.delete(shareId);
    const l = this.byId(shareId);
    if (!l) return;
    this.edit(l.id, { owed: l.owed.filter((x) => !runs.includes(x)), ...(history ? { history: true } : {}) });
    this.handOver(this.byId(l.id)!);
  }

  private onGot(from: string, m: Extract<WhaleMsg, { k: 'whale_got' }>): void {
    const going = this.from(from, m.id) && this.packs.get(m.id);
    if (going && going.pack === m.pack) this.taken(m.id, going.runs, going.history);
  }

  private onPart(from: string, m: Extract<WhaleMsg, { k: 'whale_part' }>): void {
    const l = this.from(from, m.id);
    // Not before it is known since when the two were apart: it comes again, with the answer to this computer's first word.
    if (!l || l.state !== 'on' || m.i >= m.of || (l.home && !this.heard.has(l.id))) return;
    // One package at a time from each share: a new one takes the place of one that broke off.
    const had = this.coming.get(l.id);
    const at = had?.pack === m.pack && had.parts.length === m.of ? had : { pack: m.pack, parts: Array.from({ length: m.of }, (): string | undefined => undefined) };
    at.parts[m.i] = m.data;
    this.coming.set(l.id, at);
    if (at.parts.some((p) => p === undefined)) return;
    this.coming.delete(l.id);
    // Too many at once: it isn't said to be taken, so it comes again later.
    if (!this.takeIn(l, at.parts.join(''))) return;
    // Also one that didn't read: sent again it wouldn't either.
    if (this.deps.port.flush()) this.deps.send(l.peer, { k: 'whale_got', id: l.id, pack: m.pack }, { reliable: false });
  }

  /** → whether it is done with; false: it is to come again. */
  private takeIn(l: Link, text: string): boolean {
    const { port } = this.deps;
    const pack = readPack(text);
    const s = this.item(l.sid);
    if (!pack || !s) return true;
    const now = this.now() + COVER_SKEW_MS;
    // Only the home has a history from before, and it comes once.
    if (pack.history) {
      if (l.home || l.history) return true;
      this.edit(l.id, { history: true });
      keepNumbers(port, l.sid, pack, now);
      return true;
    }
    const run = pack.run?.run;
    if (!run || !this.goes(run)) return true;
    // At its home, one a clock or an event started there counts only from while the two were apart; one the friend pressed for, from any time since it is shared.
    if (l.home && !(byHand(run) ? run.startedAt >= (l.sharedAt ?? 0) - COVER_SKEW_MS : within(l.apart, run.startedAt))) return true;
    // An id that is here already is this computer's own run, whatever it says; and one slot has one run.
    if (port.hasRun(run.id) || port.folders.list(run.id).length || port.runsOf(l.sid).some((r) => !r.ranBy && r.state !== 'skipped' && sameWork(r, run))) return true;
    if (!this.few(this.ranLately, l.id, RUNS_AN_HOUR)) return false;
    const mine = keepRun(port, pack.run!, l.sid, { id: l.peer, name: l.name }, this.now());
    port.adopt([mine]);
    keepNumbers(port, l.sid, pack, now);
    // Each computer counts the failures of its own runs: one that fails there may well work here.
    port.ended(this.item(l.sid)!, mine);
    port.tidy();
    return true;
  }

  /** What is on its mind at home: the moments ahead, and the thoughts that led to something. */
  private sendMind(l: Link): void {
    if (!l.home) return;
    const mind = this.deps.port.chats.mindOf(l.sid);
    // What came out of this person's chat with it stays here.
    const from = l.sharedAt ?? 0;
    const thoughts = mind.thoughts.filter((t) => t.at >= from);
    const moments = mind.moments.filter((m) => !m.own && m.setAt >= from);
    const led = thoughts.filter((t) => !t.own && t.did !== 'nothing' && t.did !== 'failed').slice(-20).map(({ looked: _l, late: _t, ...t }) => t);
    const what = JSON.stringify([moments, led]);
    if (this.minds.get(l.id) === what) return;
    this.minds.set(l.id, what);
    const secrets = this.secrets(l.sid);
    const clean = JSON.parse(this.masked(what, secrets)) as [Mind['moments'], Mind['thoughts']];
    this.deps.send(l.peer, { k: 'whale_mind', id: l.id, moments: z.array(Moment).parse(clean[0].slice(0, 20)), thoughts: z.array(Thought).parse(clean[1]) }, { reliable: true, key: `whale_mind:${l.id}` });
  }

  private onMind(from: string, m: Extract<WhaleMsg, { k: 'whale_mind' }>): void {
    const l = this.from(from, m.id);
    if (l && !l.home && l.state === 'on') this.deps.port.chats.setMind(l.sid, { moments: m.moments, thoughts: m.thoughts } as unknown as Mind);
  }

  // ---------------------------------------------------------------- variables, by name

  /** Ask the friend for a variable it lacks here. */
  ask(sid: string, variable: string): void {
    const l = this.need(sid);
    if (!usesIt(l.agreed, variable)) throw new Error(`This whale doesn’t use ${variable}`);
    const had = this.mine.find((a) => a.share === l.id && a.variable === variable);
    const a: MyAsk = had ?? { q: newId(), share: l.id, variable, at: this.now() };
    this.mine = [...this.mine.filter((x) => x !== had), a].slice(-100);
    this.deps.send(l.peer, { k: 'whale_ask', id: l.id, q: a.q, name: variable }, { reliable: true, key: `whale_ask:${l.id}:${variable}` });
    this.changed();
  }

  /** All the variables a whale of yours has here: what its steps get, and its project's .env files, which they may read themselves. */
  private varsOf(s: Sentinel): Readonly<Record<string, string>> {
    return { ...(s.projectId ? this.deps.projectVars?.(s.projectId) : {}), ...this.deps.port.env(s.projectId, s.id) };
  }

  private async teamHas(s: Sentinel, peer: string, names: readonly string[], vars: Readonly<Record<string, string>>): Promise<readonly string[]> {
    if (!s.projectId || !names.length) return [];
    return (await this.deps.teamHas?.(s.projectId, peer, Object.fromEntries(names.map((n) => [n, vars[n]!])))) ?? [];
  }

  /** At its home: what the friend's copy says it lacks, that is here and isn't shared yet. */
  private canGive(l: Link): string[] {
    const s = l.home && l.state === 'on' && l.they.lacks.length ? this.item(l.sid) : undefined;
    if (!s || onlyAtHome(l.agreed)) return [];
    const asked = this.asks.filter((a) => a.share === l.id).map((a) => a.variable);
    return helps(l.agreed, givable(l.agreed, this.varsOf(s)), l.they.lacks).filter((n) => !l.grants?.includes(n) && !asked.includes(n));
  }

  /** The friend's copy lacks something you have: it goes at once when the team shares it already or you trust them fully, else you are asked. */
  private offerVars(l: Link): void {
    const names = this.canGive(l).filter((n) => !l.refused?.includes(n));
    const what = names.join(' ');
    const s = this.item(l.sid);
    if (!s || !names.length || this.teamAsked.get(l.id) === what) return;
    this.teamAsked.set(l.id, what);
    const known = this.trusts(l) ? Promise.resolve(names) : this.teamHas(s, l.peer, names, this.varsOf(s));
    void known.catch((): readonly string[] => []).then((had) => {
      const now = this.closed ? undefined : this.byId(l.id);
      if (!now) return;
      if (had.length) this.grant(now, had);
      const left = names.filter((n) => !had.includes(n));
      if (left.length) this.deps.notify({ kind: 'needsYou', tag: 'question', title: canGiveWords(l, l.agreed.look.name, left), body: canGiveSees(l, left), need: `whale-give:${l.id}`, key: `whale-give:${l.id}:${what}`, channel: botChannel(l.sid) });
      this.changed();
    });
  }

  private grant(l: Link, names: readonly string[]): void {
    this.edit(l.id, { grants: [...new Set([...(l.grants ?? []), ...names])], refused: (l.refused ?? []).filter((n) => !names.includes(n)) });
    this.giveVars(this.byId(l.id)!);
  }

  /** Your answer: the friend's copy gets these variables of yours, now or once their computer is there. Or it doesn't. */
  giveNames(sid: string, names: readonly string[], yes: boolean): void {
    const l = this.need(sid);
    if (!l.home) throw new Error(`${l.name} shares this whale with you: only ${l.name} shares its variables`);
    const can = this.canGive(l);
    const those = names.filter((n) => can.includes(n));
    if (!those.length) throw new Error('There is nothing to share any more');
    if (yes) this.grant(l, those);
    else this.edit(l.id, { refused: [...new Set([...(l.refused ?? []), ...those])] });
    this.changed();
  }

  /** What you share of its variables goes over the live link: each once, again when it changed, or when it didn't get there. */
  private giveVars(l: Link): void {
    const s = l.home && l.state === 'on' && l.grants?.length && l.they.answers && this.deps.isLinked(l.peer) ? this.item(l.sid) : undefined;
    if (!s) return;
    const now = this.now();
    const all = this.varsOf(s);
    let room = GIVES_BYTES;
    const vars = givable(l.agreed, all).filter((n) => l.grants!.includes(n)).flatMap((name) => {
      const value = all[name]!;
      const last = this.sentVars.get(`${l.id} ${name}`);
      const lost = last && helps(l.agreed, [name], l.they.lacks).length > 0 && now - last.at >= PACK_AGAIN_MS;
      if ((last?.mark === markOf(value) && !lost) || room < value.length) return [];
      room -= value.length;
      return [{ name, value }];
    }).slice(0, GIVES_MOST);
    if (!vars.length || !this.deps.send(l.peer, { k: 'whale_gives', id: l.id, vars }, { reliable: false })) return;
    for (const v of vars) this.wasSent(l, v.name, v.value);
  }

  private wasSent = (l: Link, name: string, value: string): void => void this.sentVars.set(`${l.id} ${name}`, { mark: markOf(value), at: this.now() });

  /** Its owner shares these with it. One of this person's own is never replaced. */
  private onGives(from: string, m: Extract<WhaleMsg, { k: 'whale_gives' }>): void {
    const l = this.from(from, m.id);
    if (!l || l.home || l.state !== 'on') return;
    const own = this.deps.vars.of(l.sid);
    const take = m.vars.filter(({ name, value }) => usesIt(l.agreed, name) && value !== '' && teamValueOk(value) && own[name] !== value && (own[name] === undefined || l.marks?.[name] === markOf(own[name])));
    if (!take.length) return;
    for (const { name, value } of take) this.deps.vars.set(l.sid, name, value);
    const names = take.map((v) => v.name);
    this.edit(l.id, { given: [...new Set([...l.given, ...names])], marks: { ...l.marks, ...Object.fromEntries(take.map((v) => [v.name, markOf(v.value)])) }, stuck: undefined });
    this.mine = this.mine.filter((a) => a.share !== l.id || !names.includes(a.variable));
    const fresh = names.filter((n) => own[n] === undefined);
    const after = this.byId(l.id)!;
    if (fresh.length) {
      // What it asked you for is here now.
      if (!lacksAny(this.lacks(after)) && this.deps.port.chats.askOf(l.sid)?.offer === 'whale') this.deps.port.chats.setAsk(l.sid, undefined);
      this.say(l, `${l.name} shares ${changeWords(fresh)} with me, so I can work on your computer too.`);
    }
    this.stand();
    this.changed();
    this.beat(after, true);
  }

  private onAsk(from: string, m: Extract<WhaleMsg, { k: 'whale_ask' }>): void {
    const l = this.from(from, m.id);
    if (!l || l.state !== 'on') return;
    // Only one this whale names, in the version you said yes to, and that you have.
    const value = usesIt(l.agreed, m.name) ? this.valueOf(l.sid, m.name) : undefined;
    // You said yes to this one: a Beluga that can't be sent it by itself gets it as the answer.
    if (value !== undefined && l.home && l.grants?.includes(m.name)) return void (this.deps.send(from, { k: 'whale_var', id: l.id, q: m.q, value }, { reliable: false }) && this.wasSent(l, m.name, value));
    if (value === undefined) return void this.deps.send(from, { k: 'whale_var', id: l.id, q: m.q }, { reliable: true });
    if (this.asks.some((a) => a.id === m.q || (a.share === l.id && a.variable === m.name)) || !this.few(this.askedLately, l.id, ASKS_AN_HOUR)) return;
    const a: VarAsk = { id: m.q, share: l.id, variable: m.name, at: this.now() };
    this.asks = [...this.asks, a];
    this.deps.notify({ kind: 'needsYou', tag: 'question', title: varAskWords({ name: l.name, variable: m.name, whale: l.agreed.look.name }), body: 'Send it, or not. Nobody sees its value on the way.', need: `whale-var:${a.id}`, key: `whale-var:${a.id}`, channel: botChannel(l.sid) });
    this.changed();
  }

  /** Your answer to a friend who asks for a variable. A yes sends the value now, over the link, or not at all. */
  give(askId: string, yes: boolean): void {
    const a = this.asks.find((x) => x.id === askId);
    const l = a && this.byId(a.share);
    if (!a || !l) throw new Error('That question isn’t here any more');
    if (yes) {
      const value = this.valueOf(l.sid, a.variable);
      if (value === undefined || !usesIt(l.agreed, a.variable)) throw new Error(`${a.variable} isn’t set here any more, or the whale doesn’t use it now`);
      if (!this.deps.isLinked(l.peer) || !this.deps.send(l.peer, { k: 'whale_var', id: l.id, q: a.id, value }, { reliable: false })) throw new Error(`${l.name}’s computer is off or out of reach. A value goes straight there and waits nowhere, so say yes again when it is on`);
      // A yes to it is one to the value it has later too.
      this.wasSent(l, a.variable, value);
      if (l.home) this.edit(l.id, { grants: [...new Set([...(l.grants ?? []), a.variable])] });
    } else this.deps.send(l.peer, { k: 'whale_var', id: l.id, q: a.id }, { reliable: true });
    this.asks = this.asks.filter((x) => x !== a);
    this.changed();
  }

  private onVar(from: string, m: Extract<WhaleMsg, { k: 'whale_var' }>): void {
    const l = this.from(from, m.id);
    // Only the answer to a question of this computer, for the name it asked.
    const a = l && this.mine.find((x) => x.q === m.q && x.share === l.id);
    if (!l || !a) return;
    this.mine = this.mine.filter((x) => x !== a);
    if (m.value === undefined || !teamKeyOk(a.variable) || !teamValueOk(m.value)) {
      this.say(l, `${l.name} didn’t send ${a.variable}. ${l.home ? 'You can add it yourself.' : `You can add it yourself, or leave me to ${l.name}’s computer.`}`);
      return this.changed();
    }
    this.deps.vars.set(l.sid, a.variable, m.value);
    this.edit(l.id, { given: [...new Set([...l.given, a.variable])], marks: { ...l.marks, [a.variable]: markOf(m.value) }, stuck: undefined });
    this.say(l, `${l.name} sent ${a.variable}. It is one of my variables here now.`);
    this.stand();
    this.changed();
    this.beat(this.byId(l.id)!, true);
  }

  /** One of the variables the whale has here, its project's and yours included: you share it by your yes. */
  private valueOf(sid: string, name: string): string | undefined {
    const s = this.item(sid);
    const value = s?.friend ? this.deps.vars.of(sid)[name] : s && this.varsOf(s)[name];
    return value !== undefined && value !== '' && teamValueOk(value) ? value : undefined;
  }

  /** It lacks something here: said once for each thing in its chat, with what can be done. */
  private askAbout(l: Link): void {
    const { port } = this.deps;
    if (l.home || l.toHome || onlyAtHome(l.agreed) || port.chats.askOf(l.sid) || !this.missing.has(l.id)) return;
    const lacks = this.lacks(l);
    const variable = lacks.variables.find((v) => !l.asked.includes(v) && !l.promised?.includes(v));
    const other = variable ? undefined : lacks.others.find((v) => !l.asked.includes(v));
    const what = variable ?? other;
    const s = this.item(l.sid);
    if (!what || !s) return;
    this.edit(l.id, { asked: [...l.asked, what].slice(-60) });
    const text = variable ? `To go on here while ${l.name}’s computer is off, I need the variable ${variable}. ${l.name} can send it, or you add your own.` : `To go on here while ${l.name}’s computer is off, I need ${other}. It isn’t on your computer.`;
    port.voice.asks(s, { text, choices: variable ? [askThem(l.name), ADD_IT, leaveIt(l.name)] : [LOOK_AGAIN, leaveIt(l.name)], offer: 'whale' });
  }

  /** You tapped an answer to that. */
  tapped(sid: string, choice: string): void {
    const l = this.of(sid);
    if (!l) return;
    if (choice === leaveIt(l.name)) {
      this.edit(l.id, { toHome: true });
      this.say(l, `All right. ${l.name}’s computer does it alone, and you get what I find.`);
    } else if (choice === askThem(l.name)) {
      const variable = [...l.asked].reverse().find((v) => this.lacks(l).variables.includes(v));
      if (variable) this.ask(sid, variable);
      this.say(l, variable ? `I asked ${l.name} for ${variable}.` : 'I have it already.');
    } else if (choice === ADD_IT) this.say(l, 'Good. Add it in About me, at What I can use. I look again by myself.');
    else {
      this.missing.delete(l.id);
      this.edit(l.id, { asked: l.asked.filter((v) => !this.lacks(l).others.includes(v)), stuck: undefined });
      this.look(l.id, l.agreed);
      this.say(l, 'I look again.');
    }
    this.changed();
  }

  /** Whether it may step in here at all: yours to say, for a friend's. */
  stepIn(sid: string, yes: boolean): void {
    const l = this.need(sid);
    if (l.home) throw new Error('It lives on your computer already');
    this.edit(l.id, { toHome: yes ? undefined : true, ...(yes ? { asked: [], stuck: undefined } : {}) });
    if (!yes) this.deps.port.stopRuns(sid);
    this.stand();
    this.changed();
  }

  // ---------------------------------------------------------------- the end

  /** You stop sharing it, or take a friend's off. */
  end(sid: string): void {
    const l = this.need(sid);
    this.deps.send(l.peer, { k: 'whale_stop', id: l.id, why: 'stopped' }, { reliable: true, key: `whale:${l.id}` });
    this.over(l, `You stopped sharing me with ${l.name}.`, `You stopped this. ${l.name}’s whale runs on their computer only, and what I found so far stays here.`);
  }

  private onStop(from: string, m: Extract<WhaleMsg, { k: 'whale_stop' }>): void {
    const offer = this.offers.find((o) => o.id === m.id && o.peer === from);
    if (offer) {
      this.offers = this.offers.filter((o) => o !== offer);
      return this.changed();
    }
    const l = this.from(from, m.id);
    if (!l) return;
    if (m.why === 'gone') return this.over(l, `${l.name} took me off their computer. I am only yours again.`, `${l.name} deleted this whale. I don’t run any more, and what I found so far stays here.`);
    this.over(l, `${l.name} stopped sharing me with you. I am only yours again.`, `${l.name} stopped sharing me. I don’t run here any more, and what I found so far stays here.`);
  }

  /** Nothing of it runs here for the friend any more. What they had, or this person has, stays. */
  private over(l: Link, home: string, copy: string): void {
    this.links = this.links.filter((x) => x.id !== l.id);
    this.asks = this.asks.filter((a) => a.share !== l.id);
    this.mine = this.mine.filter((a) => a.share !== l.id);
    for (const map of [this.sentDef, this.minds, this.missing, this.packs, this.coming, this.said, this.askedAt, this.lastN, this.pressed, this.askedLately, this.leftLately, this.ranLately, this.wants, this.unanswered, this.saidGoing, this.teamAsked]) map.delete(l.id);
    for (const key of this.sentVars.keys()) if (key.startsWith(`${l.id} `)) this.sentVars.delete(key);
    this.heard.delete(l.id);
    const s = this.item(l.sid);
    if (s) {
      // What the friend gave it to work with is theirs again.
      for (const name of l.given) this.deps.vars.set(l.sid, name, undefined);
      if (!l.home) {
        this.deps.port.stopRuns(l.sid);
        this.deps.port.chats.setAsk(l.sid, undefined);
        this.put({ ...s, paused: true, pausedWhy: `${l.name} doesn’t share it with you any more`, updatedAt: this.now() });
      }
      if (l.state === 'on') this.say(l, l.home ? home : copy);
    }
    this.deps.port.heldChanged();
    this.changed();
  }

  /** One was deleted here, by you or because it moved: the other side hears so. */
  removed(sid: string): void {
    const l = this.of(sid);
    if (!l) return;
    this.deps.send(l.peer, { k: 'whale_stop', id: l.id, why: 'gone' }, { reliable: true, key: `whale:${l.id}` });
    this.over(l, '', '');
  }

  /** Friends who are none any more, or blocked; whales and offers that are gone. */
  private sweep(): void {
    const online = this.deps.online();
    for (const l of this.links) {
      if (!this.item(l.sid)) this.removed(l.sid);
      else if ((online && !this.deps.isFriend(l.peer)) || this.deps.trust(l.peer) === 'blocked') {
        if (this.deps.isFriend(l.peer)) this.deps.send(l.peer, { k: 'whale_stop', id: l.id, why: 'stopped' }, { reliable: true, key: `whale:${l.id}` });
        this.over(l, `I am only yours again: ${l.name} isn’t your friend any more, or you blocked them.`, `${l.name} isn’t your friend any more, or you blocked them. I don’t run here now. What I found so far stays.`);
      }
    }
    const now = this.now();
    const offers = this.offers.filter((o) => now - o.at < OFFER_TTL_MS && (!online || this.deps.isFriend(o.peer)) && this.deps.trust(o.peer) !== 'blocked');
    if (offers.length !== this.offers.length) {
      this.offers = offers;
      this.changed();
    }
    for (const l of this.links) if (l.state === 'on') (l.home ? this.offerVars(l) : this.askAbout(l));
  }

  // ---------------------------------------------------------------- frames

  /** A friend's message, over their own link (`passed`: another computer of yours heard it, and passed it here). */
  receive(from: string, m: WhaleMsg, passed = false): void {
    if (this.closed || !this.deps.isFriend(from) || this.deps.trust(from) === 'blocked') return;
    if (m.k !== 'whale_offer' && m.k !== 'whale_clone' && !this.from(from, m.id) && !this.offers.some((o) => o.id === m.id && o.peer === from)) {
      // Another computer of yours may keep it.
      const kept = passed || m.k === 'whale_stop' ? 1 : (this.deps.pass?.({ f: from, m }) ?? 0);
      // Nobody of yours keeps it any more (its list was lost): theirs ends too, or it would wait for a word for ever.
      if (!kept && m.k === 'whale_here' && !this.deps.others?.()) this.deps.send(from, { k: 'whale_stop', id: m.id, why: 'gone' }, { reliable: true, key: `whale:${m.id}` });
      return;
    }
    switch (m.k) {
      case 'whale_offer':
      case 'whale_clone':
        return this.onOffer(from, m);
      case 'whale_answer':
        return this.onAnswer(from, m);
      case 'whale_def':
        return this.onDef(from, m);
      case 'whale_here':
        return this.onHere(from, m);
      case 'whale_part':
        return this.onPart(from, m);
      case 'whale_got':
        return this.onGot(from, m);
      case 'whale_mind':
        return this.onMind(from, m);
      case 'whale_run':
        return this.onRun(from, m);
      case 'whale_ask':
        return this.onAsk(from, m);
      case 'whale_var':
        return this.onVar(from, m);
      case 'whale_gives':
        return this.onGives(from, m);
      case 'whale_stop':
        return this.onStop(from, m);
    }
  }

  /** What another computer of yours heard from a friend. */
  receivePassed(payload: unknown, read: (raw: unknown) => WhaleMsg | undefined): void {
    const got = Passed.safeParse(payload);
    const m = got.success ? read(got.data.m) : undefined;
    if (got.success && m) this.receive(got.data.f, m, true);
  }

  // ---------------------------------------------------------------- parts

  private item = (sid: string): Sentinel | undefined => this.deps.port.items().find((s) => s.id === sid);
  private of = (sid: string): Link | undefined => this.links.find((l) => l.sid === sid);
  private byId = (shareId: string): Link | undefined => this.links.find((l) => l.id === shareId);
  /** The share a message names, when it is with the one who sent it. */
  private from = (peer: string, shareId: string): Link | undefined => this.links.find((l) => l.id === shareId && l.peer === peer);
  private need(sid: string): Link {
    const l = this.of(sid);
    if (!l) throw new Error('This whale isn’t shared with a friend');
    return l;
  }
  private trusts = (l: Link): boolean => this.deps.trust(l.peer) === 'full';

  private few(when: Map<string, readonly number[]>, key: string, most: number): boolean {
    const now = this.now();
    const lately = (when.get(key) ?? []).filter((t) => now - t < 3_600_000);
    when.set(key, lately.length < most ? [...lately, now] : lately);
    return lately.length < most;
  }

  private edit(shareId: string, patch: Partial<Link>): void {
    this.links = this.links.map((l) => (l.id === shareId ? { ...l, ...patch } : l));
    // Also who has it now (gaveAt, stood): after a restart both sides go by what was written down.
    this.file?.changed();
  }

  /** Into the pod, as this service's change. */
  private put(s: Sentinel, cursor?: { readonly value: unknown }): void {
    this.applying = true;
    try {
      this.deps.port.put(s, cursor);
    } finally {
      this.applying = false;
    }
  }

  private say(l: Pick<Link, 'sid'>, text: string): void {
    const s = this.item(l.sid);
    if (s && text) this.deps.port.voice.says(s, text, { kind: 'note' });
  }

  /** Values that must not leave with what it did: its own variables, the pod's, and what looks like a key among the ones its steps get here. */
  private secrets(sid: string): Readonly<Record<string, string>> {
    const s = this.item(sid);
    const own = this.deps.vars.of(sid);
    if (!s || s.friend) return own;
    // Of its project's .env files, only what its friend was given: a step may read those by itself.
    const files = Object.entries((s.projectId && this.deps.projectVars?.(s.projectId)) || {}).filter(([k]) => this.of(sid)?.grants?.includes(k));
    const all = [...files, ...Object.entries(this.deps.port.env(s.projectId, sid))].filter(([k, v]) => SECRET_NAME.test(k) || /:\/\/[^/\s:@]*:[^/\s@]+@/.test(v));
    return { ...Object.fromEntries(all), ...this.deps.vars.pod?.(), ...own };
  }

  private masked = (text: string, secrets: Readonly<Record<string, string>>): string => Object.values(secrets).filter((v) => v.length >= MASK_MIN).reduce((t, v) => t.split(JSON.stringify(v).slice(1, -1)).join('[redacted]'), redactTokens(text));

  /** A key written out in a step would go to the friend with it. */
  private hasKey(sid: string, d: WhaleDef, fields: readonly WhaleField[] = WHALE_FIELDS): boolean {
    const text = JSON.stringify(fields.map((f) => d[f]));
    return this.masked(text, this.secrets(sid)) !== text;
  }

  private changed(): void {
    this.file?.changed();
    this.publish();
  }

  private publish(): void {
    if (this.closed) return;
    const view = this.view();
    const text = JSON.stringify(view);
    if (text === this.shown) return;
    this.shown = text;
    this.deps.show(view);
  }

  private view(): WhaleShares {
    const shares = this.links.map((l): WhaleShare => {
      const only = onlyAtHome(l.agreed);
      const lacks = l.home ? undefined : this.lacks(l);
      const { waits } = whaleLine(l.agreed, l.newest, this.trusts(l), l.sleeps);
      const s = this.item(l.sid);
      const give = this.canGive(l);
      const here = !l.home && this.whyNot(l) === undefined;
      const theirs = l.home && l.they.going && l.gaveAt !== undefined;
      const there = this.now() - l.they.seen < THERE_MS && l.they.left === undefined;
      return {
        id: l.id,
        sentinelId: l.sid,
        peerId: l.peer,
        name: l.name,
        home: l.home,
        ...(l.state === 'offered' ? { offered: true as const } : {}),
        runs: here || theirs || (l.home && l.gaveAt !== undefined && s !== undefined && this.held(s)) ? 'friend' : l.home || there ? 'home' : 'nobody',
        ...(this.runsThere(l) ? { runningThere: true as const } : {}),
        ...(only ? { only } : {}),
        ...(lacks ? { lacks } : {}),
        ...(l.home && l.they.lacks.length ? { theirLacks: l.they.lacks } : {}),
        ...(give.length ? { canGive: { names: give, ...(give.every((n) => l.refused?.includes(n)) ? { later: true as const } : {}) } } : {}),
        ...(l.home && l.grants?.length ? { gives: l.grants } : {}),
        ...(l.toHome ? { leftToHome: true as const } : {}),
        ...(!l.home && l.tz && l.tz !== this.deps.tz() ? { tz: l.tz } : {}),
        ...(waits.length ? { waits: { version: versionOf(l.newest), changes: waits, parts: beforeAfter(l.agreed, l.newest), at: l.waitsAt ?? this.now(), ...(l.later ? { later: true as const } : {}) } } : {}),
        ...(l.state === 'on' && !l.theyUse && this.sentDef.has(l.id) ? { theyWait: true as const } : {}),
      };
    });
    return {
      shares,
      offers: this.offers.map((o): WhaleOffer => {
        const only = onlyAtHome(o.def);
        return { id: o.id, version: versionOf(o.def), peerId: o.peer, name: this.deps.nameFor(o.peer), def: o.def, ...(only ? { only } : {}), lacks: { ...this.lacking(o.def, {}, this.missing.get(o.id)), variables: lackedAfter(o.def, o.gives ?? []) }, at: o.at, ...(o.gives?.length ? { gives: o.gives } : {}), ...(o.clone ? { clone: true as const, blanks: blanksIn(o.def) } : {}) };
      }),
      asks: this.asks.flatMap((a): WhaleVarAsk[] => {
        const l = this.byId(a.share);
        return l ? [{ id: a.id, sentinelId: l.sid, peerId: l.peer, name: l.name, whale: l.agreed.look.name, variable: a.variable, at: a.at }] : [];
      }),
    };
  }

  private load(raw: unknown): void {
    const saved = Saved.partial().safeParse(raw);
    if (!saved.success) return;
    const each = <T,>(list: readonly unknown[] | undefined, one: z.ZodType): T[] => (list ?? []).flatMap((x) => { const r = one.safeParse(x); return r.success ? [r.data as T] : []; });
    this.links = each<Link>(saved.data.links, Link).map((l) => ({ ...l, newest: readDef(l.newest), agreed: readDef(l.agreed) }));
    this.offers = each<Offer>(saved.data.offers, Offer);
    this.asks = each<VarAsk>(saved.data.asks, VarAsk);
    this.mine = each<MyAsk>(saved.data.mine, MyAsk);
  }
}

/** Names that carry a credential, by the name alone. */
const SECRET_NAME = /PASSWORD|PASSWD|SECRET|PRIVATE|SERVICE_ROLE|API_?KEY|TOKEN|CREDENTIAL|_KEY$|_DSN$|_URL$/i;

const services = new WeakMap<object, Whales>();
export const attachWhales = (session: object, w: Whales | undefined): void => void (w ? services.set(session, w) : services.delete(session));
export const whalesOf = (session: object): Whales | undefined => services.get(session);
export function needWhales(session: object): Whales {
  const w = services.get(session);
  if (!w) throw new Error('Sharing a whale needs the Beluga network: turn it on in Settings › People & access');
  return w;
}
