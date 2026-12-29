import path from 'node:path';
import { z } from 'zod';
import type { PlaceCare } from '../../core/sentinel/place-care.js';
import type { Run, RunSummary, Sentinel } from '../../core/sentinel/model.js';
import { toolsOf } from '../../core/sentinel/needs.js';
import { readJson, writeJson } from '../../net/mesh/files.js';
import { Care, type Finding } from '../../shared/factory-care.js';
import { type PlaceFacts, type Tried, findingsOf, limitsOf, mayTry, stops, withWaiting } from './rules.js';

/**
 * Looks after the whales on a factory (rules.ts has what counts): makes ready what a run needs, puts
 * right what is safe after a failure, and keeps one list for each person of what only they can do. Once
 * that is done the whales that waited run by themselves. An owner is a member, or '' for the factory's
 * own; one owner's things are never looked at or changed for another.
 */

const Book = z.record(z.string(), z.array(Care));
const LOOK_MS = 60_000;

export interface CareDeps {
  /** The factory's folder; null: in memory (tests). */
  readonly dir: string | null;
  readonly name: () => string;
  /** Whose sign-ins a whale runs with ('' the factory's own). */
  readonly ownerOf: (s: Sentinel) => string;
  readonly facts: (owner: string) => Promise<Omit<PlaceFacts, 'name'>>;
  /** Do what is safe about it, for this owner. Throws when it didn't help. */
  readonly repair: (owner: string, finding: Finding) => Promise<void>;
  /** A whale that waited goes on. */
  readonly goOn: (id: string) => void;
  readonly changed: () => void;
  readonly now?: () => number;
}

export class FactoryCare implements PlaceCare {
  private book: z.infer<typeof Book>;
  private readonly tried = new Map<string, Tried>();
  private looking: Promise<void> | undefined;

  constructor(private readonly deps: CareDeps) {
    const got = Book.safeParse(deps.dir ? readJson(this.file) : {});
    this.book = got.success ? got.data : {};
  }

  private get file(): string {
    return path.join(this.deps.dir ?? '', 'care.json');
  }
  private now = (): number => (this.deps.now ?? Date.now)();

  /** What waits for this owner. */
  waiting = (owner: string): readonly Care[] => this.book[owner] ?? [];
  /** What waits for an admin, whoever's work it stops: never whose. */
  forAdmins(): readonly Care[] {
    const all = Object.values(this.book).flat().filter((c) => c.finding.who === 'admin');
    return all.filter((c, i) => all.findIndex((x) => x.finding.id === c.finding.id) === i).map((c) => ({ ...c, whales: [] }));
  }

  before = async (s: Sentinel, runs: readonly RunSummary[]): Promise<string | undefined> => {
    const owner = this.deps.ownerOf(s);
    const needs = toolsOf(s, runs);
    // One that uses nothing of theirs there is not held up by a look.
    if (!needs.some((n) => n.sure)) return undefined;
    const { left } = await this.tend(owner, (all) => stops(all, needs, s));
    const theirs = left.filter((f) => f.who !== 'beluga');
    return theirs.length ? this.wait(owner, s, theirs) : undefined;
  };

  failed = async (s: Sentinel, run: Run, runs: readonly RunSummary[]): Promise<{ readonly again: string } | { readonly waits: string } | undefined> => {
    const owner = this.deps.ownerOf(s);
    const needs = toolsOf(s, runs);
    const { left, fixed } = await this.tend(owner, (all) => stops(all, needs, s, run));
    const theirs = left.filter((f) => f.who !== 'beluga');
    if (theirs.length) return { waits: this.wait(owner, s, theirs) };
    return fixed.length && !left.length ? { again: fixed.join('. ') } : undefined;
  };

  check = async (s: Sentinel): Promise<string> => {
    const all = await this.look(this.deps.ownerOf(s));
    return all.length ? all.map((f) => `- ${f.why}. ${WHO[f.who]}`).join('\n') : `Nothing is wrong on ${this.deps.name()} with what your user has there. The cause is somewhere else.`;
  };

  fix = async (s: Sentinel): Promise<string> => {
    const { fixed, left } = await this.tend(this.deps.ownerOf(s), (all) => all);
    return [...(fixed.length ? [`Put right: ${fixed.join('. ')}.`] : []), ...(left.length ? ['Still wrong:', ...left.map((f) => `- ${f.why}. ${WHO[f.who]}`)] : ['Nothing else is wrong there.'])].join('\n');
  };

  limits = (): readonly string[] => limitsOf(this.deps.name());

  /** Something changed there (a sign-in, a Chrome), or a minute went by: what is done goes from the list, and its whales go on. */
  recheck(): Promise<void> {
    if (!Object.values(this.book).some((l) => l.length)) return Promise.resolve();
    this.looking ??= this.again().finally(() => (this.looking = undefined));
    return this.looking;
  }

  /** → stop. */
  watch(everyMs = LOOK_MS): () => void {
    const timer = setInterval(() => void this.recheck().catch(() => undefined), everyMs);
    timer.unref();
    return () => clearInterval(timer);
  }

  forget(owner: string): void {
    this.save({ ...this.book, [owner]: [] });
  }

  private async again(): Promise<void> {
    for (const [owner, list] of Object.entries(this.book)) {
      if (!list.length) continue;
      const still = new Set((await this.look(owner)).map((f) => f.id));
      const done = list.filter((c) => !still.has(c.finding.id));
      if (!done.length) continue;
      const rest = this.waiting(owner).filter((c) => still.has(c.finding.id));
      this.save({ ...this.book, [owner]: rest });
      // One that also waits for something else goes on once that is there too.
      const held = new Set(rest.flatMap((c) => c.whales));
      for (const id of new Set(done.flatMap((c) => c.whales))) if (!held.has(id)) this.deps.goOn(id);
    }
  }

  private look = async (owner: string): Promise<Finding[]> => findingsOf({ name: this.deps.name(), ...(await this.deps.facts(owner)) });

  /** Looks, puts right what Beluga may and what concerns us, and looks again. */
  private async tend(owner: string, of: (all: readonly Finding[]) => readonly Finding[]): Promise<{ readonly fixed: string[]; readonly left: readonly Finding[] }> {
    const found = of(await this.look(owner));
    const mine = found.filter((f) => f.who === 'beluga');
    if (!mine.length) return { fixed: [], left: found };
    for (const f of mine) {
      const key = `${owner} ${f.id}`;
      const now = mayTry(this.tried.get(key), this.now());
      if (!now) continue;
      this.tried.set(key, now);
      await this.deps.repair(owner, f).catch(() => undefined);
    }
    const left = of(await this.look(owner));
    const still = new Set(left.map((f) => f.id));
    return { fixed: mine.filter((f) => !still.has(f.id)).map((f) => (f.part === 'chrome' ? 'Your Chrome there was stuck, and I started it again' : `${f.of} didn’t answer, and does now`)), left };
  }

  private wait(owner: string, s: Sentinel, findings: readonly Finding[]): string {
    const next = findings.reduce((l: readonly Care[], f) => withWaiting(l, f, s.id, this.now()), this.waiting(owner));
    this.save({ ...this.book, [owner]: [...next] });
    return findings.map((f) => f.why).join('. ');
  }

  private save(book: z.infer<typeof Book>): void {
    if (JSON.stringify(book) === JSON.stringify(this.book)) return;
    this.book = book;
    if (this.deps.dir) writeJson(this.file, book);
    this.deps.changed();
  }
}

const WHO = { beluga: 'Beluga can try it again (sentinel_place_fix).', you: 'Only your user can do that.', admin: 'Only an admin of the factory can do that.' } as const;
