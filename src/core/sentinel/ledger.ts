import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { SyncStore } from '../../net/mesh/account-sync.js';
import { canonical, readJson, writeJson } from '../../net/mesh/files.js';
import { CLOSED_KEPT_MS, type LooseEnd, LooseEndSchema } from './ends.js';
import type { Joined as JoinedEnds } from './pod-sense.js';
import { LookSchema, type Offer, type OffersLook, OfferSchema } from './offers.js';

/**
 * What the pod keeps between runs, the same on all your computers (docs/sentinel-bots.md, Loose
 * ends): the loose ends, the offers and what you said to them, and whether you were invited. Each is
 * a record with a stamp, and the later one wins wherever two meet, so the computers end up alike in
 * whichever order they hear of each other. Kept in ~/.beluga/sentinel-pod.json.
 */

export const POD_STORE = 'whale-pod';
const END = 'end:';
const ALONE = 'alone:';
const Gone = z.object({ gone: z.literal(true) });
const Joined = z.object({ ids: z.array(z.string().max(60)).min(2).max(10), say: z.string().max(200).optional() });
const Offers = z.object({ list: z.array(OfferSchema).max(12), look: LookSchema.optional() });
const Said = z.object({ no: z.record(z.string().max(40), z.number()), answered: z.array(z.string().max(60)).max(100) });
const Lead = z.object({ joined: z.array(Joined).max(20), of: z.string().max(80) });
const Once = z.object({ yes: z.literal(true) });
const Alone = z.object({ sorts: z.array(z.string().max(40)).max(30) });

/** What each record may hold; one that doesn't fit is dropped, whoever sent it. */
const schemaOf = (id: string): z.ZodType | undefined =>
  id.startsWith(END) ? z.union([Gone, LooseEndSchema]) : id.startsWith(ALONE) ? Alone : ({ offers: Offers, said: Said, lead: Lead, invited: Once, had: Once } as Record<string, z.ZodType>)[id];

const Rec = z.object({ id: z.string().min(1).max(160), at: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), v: z.unknown() });
type Rec = z.infer<typeof Rec>;
const LedgerFile = z.object({ v: z.literal(1), recs: z.array(z.unknown()).max(10_000) });

const digest = (v: unknown): string => createHash('sha256').update(canonical(v)).digest('base64url').slice(0, 16);
const versionOf = (r: Rec): string => `${r.at}.${digest(r.v)}`;
/** The later one; at the same moment, the higher digest, so both sides pick the same. */
const wins = (a: Rec, b: Rec): boolean => a.at > b.at || (a.at === b.at && digest(a.v) > digest(b.v));

export class PodLedger implements SyncStore {
  readonly name = POD_STORE;
  private recs: ReadonlyMap<string, Rec>;

  constructor(
    /** Where it is kept (none: in memory, as in tests and the demo). */
    private readonly file: string | undefined,
    private readonly now: () => number,
    /** Something changed: which records, and whether another computer sent it. */
    private readonly changed: (keys: readonly string[], remote: boolean) => void = () => undefined,
  ) {
    const read = file ? LedgerFile.safeParse(readJson(file)) : undefined;
    this.recs = new Map((read?.success ? read.data.recs : []).flatMap((raw) => ((r) => (r ? [[r.id, r] as const] : []))(this.reads(raw))));
  }

  private reads(raw: unknown): Rec | undefined {
    const r = Rec.safeParse(raw);
    if (!r.success) return undefined;
    const v = schemaOf(r.data.id)?.safeParse(r.data.v);
    return v?.success ? { ...r.data, v: v.data } : undefined;
  }

  private value<T>(id: string): T | undefined {
    return this.recs.get(id)?.v as T | undefined;
  }

  /** Several at once are one change: written and told once. */
  private put(all: ReadonlyArray<readonly [string, unknown]>): void {
    if (!all.length) return;
    const next = new Map(this.recs);
    // Never behind what is there: a computer whose clock is ahead must not win over what you just did.
    for (const [id, v] of all) next.set(id, { id, at: Math.max(Math.round(this.now()), (next.get(id)?.at ?? -1) + 1), v });
    this.keep(next);
    this.changed(all.map(([id]) => id), false);
  }

  private keep(next: ReadonlyMap<string, Rec>): void {
    // What was settled long ago goes, on each computer by the same rule.
    const old = this.now() - CLOSED_KEPT_MS;
    this.recs = new Map([...next].filter(([id, r]) => !id.startsWith(END) || !this.isOld(r, old)));
    if (this.file) writeJson(this.file, { v: 1, recs: [...this.recs.values()] });
  }
  private isOld(r: Rec, before: number): boolean {
    const v = r.v as { readonly gone?: true; readonly state?: string };
    return (v.gone === true || v.state === 'closed') && r.at < before;
  }

  // ---- what is kept

  ends(): LooseEnd[] {
    return [...this.recs].flatMap(([id, r]) => (id.startsWith(END) && !(r.v as { gone?: true }).gone ? [r.v as LooseEnd] : []));
  }
  putEnds(ends: readonly LooseEnd[]): void {
    this.put(ends.map((e) => [`${END}${e.id}`, e] as const));
  }
  /** Its whale is gone: its loose ends go with it. */
  forget(sentinelId: string): void {
    this.put(this.ends().filter((e) => e.sentinelId === sentinelId).map((e) => [`${END}${e.id}`, { gone: true }] as const));
  }

  get offers(): readonly Offer[] {
    return this.value<z.infer<typeof Offers>>('offers')?.list ?? [];
  }
  get look(): OffersLook | undefined {
    return this.value<z.infer<typeof Offers>>('offers')?.look;
  }
  setOffers(list: readonly Offer[], look: OffersLook | undefined): void {
    this.put([['offers', { list, ...(look ? { look } : {}) }]]);
  }
  get said(): z.infer<typeof Said> {
    return this.value<z.infer<typeof Said>>('said') ?? { no: {}, answered: [] };
  }
  answered(offer: Pick<Offer, 'id' | 'kind'>, yes: boolean): void {
    const was = this.said;
    this.put([['said', { no: yes ? was.no : { ...was.no, [offer.kind]: (was.no[offer.kind] ?? 0) + 1 }, answered: [...was.answered.filter((x) => x !== offer.id), offer.id].slice(-100) }]]);
  }

  get lead(): z.infer<typeof Lead> | undefined {
    return this.value('lead');
  }
  setLead(lead: { readonly joined: readonly JoinedEnds[]; readonly of: string }): void {
    this.put([['lead', lead]]);
  }

  has(once: 'invited' | 'had'): boolean {
    return this.value(once) !== undefined;
  }
  set(once: 'invited' | 'had'): void {
    if (!this.has(once)) this.put([[once, { yes: true }]]);
  }

  aloneOf(sentinelId: string): readonly string[] {
    return this.value<z.infer<typeof Alone>>(`${ALONE}${sentinelId}`)?.sorts ?? [];
  }
  setAlone(sentinelId: string, sorts: readonly string[]): void {
    this.put([[`${ALONE}${sentinelId}`, { sorts }]]);
  }
  alone(): Record<string, readonly string[]> {
    return Object.fromEntries([...this.recs].flatMap(([id, r]) => (id.startsWith(ALONE) && (r.v as z.infer<typeof Alone>).sorts.length ? [[id.slice(ALONE.length), (r.v as z.infer<typeof Alone>).sorts]] : [])));
  }

  // ---- the same on all your computers

  versions(): Map<string, string> {
    return new Map([...this.recs].map(([id, r]) => [id, versionOf(r)]));
  }
  items(keys: readonly string[]): unknown[] {
    return keys.flatMap((k) => this.recs.get(k) ?? []);
  }
  take(raw: readonly unknown[]): void {
    const next = new Map(this.recs);
    const took: string[] = [];
    for (const one of raw) {
      const r = this.reads(one);
      const here = r && next.get(r.id);
      if (!r || (here && !wins(r, here)) || (r.id.startsWith(END) && this.isOld(r, this.now() - CLOSED_KEPT_MS))) continue;
      next.set(r.id, r);
      took.push(r.id);
    }
    if (!took.length) return;
    this.keep(next);
    this.changed(took, true);
  }
}
