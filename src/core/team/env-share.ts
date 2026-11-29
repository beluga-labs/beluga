import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { readJson, writeJson } from '../../net/mesh/files.js';
import { MAX_TEAM_ENV_BYTES, MAX_TEAM_ENV_FILES, MAX_TEAM_ENV_KEYS, TEAM_ENV_KEPT, type TeamEnvAsk, type TeamEnvChoice, type TeamEnvWant, keyList, missingFrom, teamEnvDetail, teamEnvWords, teamKeyOk, teamValueOk, wantedKeys, wantsPrint } from '../../shared/team-env.js';
import type { TeamState } from './model.js';
import type { TeamMsg } from './protocol.js';
import type { TeamBoards, TeamLink, TeamPart } from './service.js';
import { readTeamEnv, teamPathOk, writeTeamKeys } from './env-files.js';

/**
 * A teamed project's env between teammates (BLG-1071). Each Mac tells its teammates which env
 * files it has and their keys, names only. A Mac that lacks keys the team has asks one teammate
 * for exactly those; the teammate sees the names and says Send Once, Always for This Team, or
 * Don't Send (the Mac, or a Needs You card on the phone). Only the values asked for travel, and
 * only over a live link (end-to-end, the mesh's Noise): never through the outbox on disk, never
 * through a mailbox. They're written 0600 into the project folder (so every new worktree gets
 * them), never over a file or a key that's there; Beluga's own project variables go into its own.
 *
 * Never: keys that make programs run other code (NODE_OPTIONS, DYLD_*…), direnv's .envrc, keys and
 * certificates, anyone on the team through others (only links, which are friends), anything a
 * Mac didn't ask for. Values are never logged, never in an ask, never on a screen.
 *
 * File: `team-env.json`: projects set to Always for This Team, and the asks said no to (each side's).
 */

export interface TeamEnvDeps {
  readonly root: (projectId: string) => string | undefined;
  readonly projectName: (projectId: string) => string;
  /** The variables Beluga keeps for a project (env.json), and adding a teammate's (never over one set). */
  readonly kept: {
    readonly vars: (projectId: string) => Readonly<Record<string, string>>;
    readonly add: (projectId: string, vars: Readonly<Record<string, string>>) => number;
  };
  /** Where team-env.json lives; null: memory only. */
  readonly dir: string | null;
  readonly read?: (root: string) => Promise<Map<string, Map<string, string>>>;
  readonly write?: (root: string, rel: string, vars: Readonly<Record<string, string>>, from: string) => Promise<string[]>;
  /** Names and counts only. */
  readonly log?: (line: string) => void;
  /** How often what this Mac has is told again (a key added to a .env since). */
  readonly retellMs?: number;
}

/** What this Mac asked a teammate for, and waits on. */
interface Asked {
  readonly id: string;
  readonly linkId: string;
  readonly peerId: string;
  readonly wants: readonly TeamEnvWant[];
  readonly print: string;
  readonly at: number;
}

const RETELL_MS = 5 * 60_000;
const newId = (): string => `te_${randomBytes(9).toString('base64url')}`;
type EnvFiles = Map<string, Map<string, string>>;
/** Wants as a message carries them. */
const wire = (wants: readonly TeamEnvWant[]): Array<{ path: string; keys: string[] }> => wants.map((w) => ({ path: w.path, keys: [...w.keys] }));

export class TeamEnv implements TeamPart {
  /** Link id → what that teammate has (names). */
  private readonly theirs = new Map<string, readonly TeamEnvWant[]>();
  /** Teammates asking me, and the link each came on. */
  private asks: TeamEnvAsk[] = [];
  private readonly askLink = new Map<string, string>();
  /** Said yes while their Mac was away: sent (read fresh) when it's back. */
  private readonly approved = new Map<string, TeamEnvAsk>();
  /** Project id → what I asked for. */
  private readonly asked = new Map<string, Asked>();
  /** What each link was last told, so the same names aren't sent again. */
  private readonly told = new Map<string, string>();
  /** One look at a project at a time. */
  private readonly checking = new Map<string, Promise<void>>();
  private always: string[] = [];
  /** Link id → the ask print they said no to (mine to them), and I said no to (theirs to me). */
  private declinedByThem: Record<string, string> = {};
  private declinedByMe: Record<string, string> = {};
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly team: TeamBoards,
    private readonly deps: TeamEnvDeps,
  ) {
    this.load();
    this.timer = setInterval(() => this.retell(), deps.retellMs ?? RETELL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  // ------------------------------------------------------------------ what I have

  private async mine(projectId: string): Promise<EnvFiles> {
    const root = this.deps.root(projectId);
    const files: EnvFiles = root ? await (this.deps.read ?? readTeamEnv)(root).catch(() => new Map()) : new Map();
    const kept = Object.entries(this.deps.kept.vars(projectId)).filter(([k, v]) => teamKeyOk(k) && teamValueOk(v));
    if (kept.length) files.set(TEAM_ENV_KEPT, new Map(kept.slice(0, MAX_TEAM_ENV_KEYS)));
    return files;
  }

  private static names(files: EnvFiles): TeamEnvWant[] {
    return [...files]
      .filter(([, vars]) => vars.size)
      .slice(0, MAX_TEAM_ENV_FILES)
      .map(([p, vars]) => ({ path: p, keys: [...vars.keys()].sort().slice(0, MAX_TEAM_ENV_KEYS) }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  private live(peerId: string, m: TeamMsg): boolean {
    return this.team.courier.send(peerId, m, { reliable: false });
  }

  /** Tell a teammate what I have (names), unless they heard it already. */
  private async tell(link: TeamLink, force = false): Promise<void> {
    if (this.team.cannot(link.peerId, 'team.env')) return;
    const files = TeamEnv.names(await this.mine(link.projectId));
    const print = wantsPrint(files);
    if (!force && this.told.get(link.id) === print) return;
    if (this.live(link.peerId, { k: 'env_names', link: link.id, files: wire(files) })) this.told.set(link.id, print);
  }

  private retell(): void {
    for (const link of this.team.allLinks()) void this.tell(link).catch(() => undefined);
  }

  // ------------------------------------------------------------------ links

  joined(link: TeamLink): void {
    void this.tell(link, true).catch(() => undefined);
  }

  linkUp(peerId: string): void {
    for (const link of this.team.allLinks()) {
      if (link.peerId !== peerId) continue;
      void this.tell(link, true).catch(() => undefined);
      const mine = this.asked.get(link.projectId);
      if (mine?.linkId === link.id) this.live(peerId, { k: 'env_ask', link: link.id, id: mine.id, wants: wire(mine.wants) });
    }
    for (const ask of [...this.approved.values()]) if (ask.peerId === peerId) void this.give(ask).catch(() => undefined);
  }

  left(link: TeamLink): void {
    this.theirs.delete(link.id);
    this.told.delete(link.id);
    this.asks = this.asks.filter((a) => this.askLink.get(a.id) !== link.id);
    for (const [id, ask] of this.approved) if (this.askLink.get(ask.id) === link.id) this.approved.delete(id);
    const mine = this.asked.get(link.projectId);
    if (mine?.linkId === link.id) this.asked.delete(link.projectId);
    this.team.publish();
  }

  receive(from: string, m: TeamMsg): boolean {
    if (m.k !== 'env_names' && m.k !== 'env_ask' && m.k !== 'env_give' && m.k !== 'env_no') return false;
    const link = this.team.linkById(m.link);
    if (!link || link.peerId !== from) return true;
    const done = (p: Promise<unknown>): void => void p.catch((err: unknown) => this.deps.log?.(`team env: ${err instanceof Error ? err.message : String(err)}`));
    if (m.k === 'env_names') {
      this.theirs.set(link.id, m.files);
      done(this.check(link.projectId));
    } else if (m.k === 'env_ask') done(this.onAsk(link, m.id, m.wants));
    else if (m.k === 'env_give') done(this.onGive(link, m));
    else this.onNo(link, m.id);
    return true;
  }

  // ------------------------------------------------------------------ asking (the Mac that lacks keys)

  /** What this project lacks that a teammate has: ask the one who has the most (one ask at a time). */
  check(projectId: string): Promise<void> {
    const before = this.checking.get(projectId) ?? Promise.resolve();
    const next = before.then(() => this.checkNow(projectId));
    this.checking.set(projectId, next.catch(() => undefined));
    return next;
  }

  private async checkNow(projectId: string): Promise<void> {
    const have = new Map([...(await this.mine(projectId))].map(([p, vars]) => [p, new Set(vars.keys())] as const));
    let best: { link: TeamLink; wants: TeamEnvWant[]; print: string } | undefined;
    for (const link of this.team.linksOf(projectId)) {
      const theirs = this.theirs.get(link.id);
      if (!theirs || this.team.cannot(link.peerId, 'team.env')) continue;
      const wants = missingFrom(theirs.filter((f) => f.path === TEAM_ENV_KEPT || teamPathOk(f.path)), have);
      if (!wants.length) continue;
      const print = wantsPrint(wants);
      if (this.declinedByThem[link.id] === print) continue;
      if (!best || wantedKeys(wants) > wantedKeys(best.wants)) best = { link, wants, print };
    }
    const was = this.asked.get(projectId);
    if (!best) {
      if (was) {
        this.asked.delete(projectId);
        this.team.publish();
      }
      return;
    }
    // Asked already (it goes again when their Mac comes back), or someone else still has it in hand.
    if (was && was.print === best.print && (was.linkId === best.link.id || this.team.deps.mesh.isLinked(was.peerId))) return;
    const ask: Asked = { id: newId(), linkId: best.link.id, peerId: best.link.peerId, wants: best.wants, print: best.print, at: this.team.now() };
    this.asked.set(projectId, ask);
    this.live(ask.peerId, { k: 'env_ask', link: ask.linkId, id: ask.id, wants: wire(ask.wants) });
    this.deps.log?.(`team env: asked ${this.team.nameOf(ask.peerId)} for ${wantedKeys(ask.wants)} key(s) for ${this.deps.projectName(projectId)}`);
    this.team.publish();
  }

  private async onGive(link: TeamLink, m: Extract<TeamMsg, { k: 'env_give' }>): Promise<void> {
    const mine = this.asked.get(link.projectId);
    // Only what this Mac asked that teammate for, under that ask.
    if (!mine || mine.id !== m.id || mine.linkId !== link.id) return;
    this.asked.delete(link.projectId);
    const name = this.team.nameOf(link.peerId);
    const root = this.deps.root(link.projectId);
    const written: string[] = [];
    for (const f of m.files) {
      const want = mine.wants.find((w) => w.path === f.path);
      if (!want) continue;
      const vars = Object.fromEntries(want.keys.flatMap((k) => (typeof f.vars[k] === 'string' && teamKeyOk(k) && teamValueOk(f.vars[k]!) ? [[k, f.vars[k]!]] : [])));
      if (!Object.keys(vars).length) continue;
      if (f.path === TEAM_ENV_KEPT) {
        const set = this.deps.kept.vars(link.projectId);
        const fresh = Object.fromEntries(Object.entries(vars).filter(([k]) => set[k] === undefined));
        if (Object.keys(fresh).length) this.deps.kept.add(link.projectId, fresh);
        written.push(...Object.keys(fresh));
      } else if (root && teamPathOk(f.path)) {
        written.push(...(await (this.deps.write ?? writeTeamKeys)(root, f.path, vars, name)));
      }
    }
    const project = this.deps.projectName(link.projectId);
    this.deps.log?.(`team env: ${written.length} key(s) from ${name} written for ${project}: ${written.join(', ')}`);
    if (written.length) {
      this.team.deps.notify?.({ kind: 'people', tag: 'joined', title: `${name} sent ${written.length === 1 ? '1 key' : `${written.length} keys`} for ${project}`, body: `${keyList(written.sort())}: added where they were missing; nothing already set changed.`, key: `team-env-got:${m.id}` });
    }
    this.team.publish();
    // Now told to everyone: others needn't send these. And anything still missing is asked for.
    for (const l of this.team.linksOf(link.projectId)) void this.tell(l).catch(() => undefined);
    await this.check(link.projectId);
  }

  private onNo(link: TeamLink, id: string): void {
    const mine = this.asked.get(link.projectId);
    if (!mine || mine.id !== id || mine.linkId !== link.id) return;
    this.asked.delete(link.projectId);
    this.declinedByThem = { ...this.declinedByThem, [link.id]: mine.print };
    this.save();
    this.team.publish();
    // Someone else on the team may have them.
    void this.check(link.projectId).catch(() => undefined);
  }

  // ------------------------------------------------------------------ asked (the Mac that has them)

  private async onAsk(link: TeamLink, id: string, wants: readonly TeamEnvWant[]): Promise<void> {
    if (this.asks.some((a) => a.id === id) || this.approved.has(id)) return;
    const have = await this.mine(link.projectId);
    // Only keys this Mac has, from files it would send.
    const fit = wants
      .filter((w) => w.path === TEAM_ENV_KEPT || teamPathOk(w.path))
      .map((w) => ({ path: w.path, keys: [...new Set(w.keys)].filter((k) => teamKeyOk(k) && have.get(w.path)?.has(k)).sort() }))
      .filter((w) => w.keys.length)
      .slice(0, MAX_TEAM_ENV_FILES);
    if (!fit.length) return;
    if (this.declinedByMe[link.id] === wantsPrint(fit)) {
      this.live(link.peerId, { k: 'env_no', link: link.id, id });
      return;
    }
    const ask: TeamEnvAsk = { id, peerId: link.peerId, name: this.team.nameOf(link.peerId), projectId: link.projectId, projectName: this.deps.projectName(link.projectId), wants: fit, at: this.team.now() };
    this.askLink.set(id, link.id);
    if (this.always.includes(link.projectId)) {
      await this.give(ask);
      return;
    }
    // A newer ask from the same teammate replaces theirs.
    this.asks = [...this.asks.filter((a) => this.askLink.get(a.id) !== link.id), ask];
    this.team.deps.notify?.({ kind: 'needsYou', tag: 'invited', title: teamEnvWords(ask), body: `${teamEnvDetail(fit)}. Only these go, over your encrypted link.`, need: `team-env:${id}`, key: `team-env:${id}` });
    this.team.publish();
  }

  /** Your answer to a teammate's ask → how many keys went, or that they go when their Mac is back. */
  async decide(id: string, choice: TeamEnvChoice): Promise<{ sent: number; waiting?: true }> {
    const ask = this.asks.find((a) => a.id === id);
    if (!ask) throw new Error('That ask was already answered');
    this.asks = this.asks.filter((a) => a !== ask);
    const linkId = this.askLink.get(id);
    if (choice === 'never') {
      if (linkId) {
        this.declinedByMe = { ...this.declinedByMe, [linkId]: wantsPrint(ask.wants) };
        this.save();
        this.live(ask.peerId, { k: 'env_no', link: linkId, id });
      }
      this.askLink.delete(id);
      this.team.publish();
      return { sent: 0 };
    }
    if (choice === 'always' && !this.always.includes(ask.projectId)) {
      this.always = [...this.always, ask.projectId];
      this.save();
    }
    this.team.publish();
    return this.give(ask);
  }

  /** Take Always for This Team back: asked each time again. */
  forget(projectId: string): void {
    this.always = this.always.filter((p) => p !== projectId);
    this.save();
    this.team.publish();
  }

  /** Send an ask's keys, read fresh now; while their Mac is away it waits here (in memory only). */
  private async give(ask: TeamEnvAsk): Promise<{ sent: number; waiting?: true }> {
    const link = this.team.linkById(this.askLink.get(ask.id) ?? '');
    if (!link) throw new Error(`${ask.name} is no longer on this project’s team`);
    if (!this.team.deps.mesh.isLinked(link.peerId)) {
      this.approved.set(ask.id, ask);
      return { sent: 0, waiting: true };
    }
    const have = await this.mine(ask.projectId);
    let bytes = 0;
    const files: Array<{ path: string; vars: Record<string, string> }> = [];
    for (const w of ask.wants) {
      const vars: Record<string, string> = {};
      for (const k of w.keys) {
        const v = have.get(w.path)?.get(k);
        if (v === undefined || !teamKeyOk(k) || !teamValueOk(v)) continue;
        bytes += k.length + v.length;
        if (bytes > MAX_TEAM_ENV_BYTES) break;
        vars[k] = v;
      }
      if (Object.keys(vars).length) files.push({ path: w.path, vars });
    }
    const keys = files.flatMap((f) => Object.keys(f.vars));
    if (keys.length && !this.live(link.peerId, { k: 'env_give', link: link.id, id: ask.id, files })) {
      this.approved.set(ask.id, ask);
      return { sent: 0, waiting: true };
    }
    this.approved.delete(ask.id);
    this.askLink.delete(ask.id);
    this.deps.log?.(`team env: ${keys.length} key(s) sent to ${ask.name} for ${ask.projectName}: ${keys.join(', ')}`);
    return { sent: keys.length };
  }

  // ------------------------------------------------------------------ screens and the file

  view(): Partial<TeamState> {
    const asked = Object.fromEntries([...this.asked].map(([projectId, a]) => [projectId, { peerId: a.peerId, name: this.team.nameOf(a.peerId), keys: wantedKeys(a.wants), at: a.at }]));
    return { envAsks: this.asks, envAlways: this.always, envAsked: asked };
  }

  private file(): string | undefined {
    return this.deps.dir ? path.join(this.deps.dir, 'team-env.json') : undefined;
  }

  private load(): void {
    const file = this.file();
    if (!file) return;
    const saved = readJson(file) as { always?: unknown; declinedByThem?: unknown; declinedByMe?: unknown } | undefined;
    const prints = (v: unknown): Record<string, string> => (v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, p]) => typeof p === 'string')) : {});
    this.always = Array.isArray(saved?.always) ? saved.always.filter((p): p is string => typeof p === 'string') : [];
    this.declinedByThem = prints(saved?.declinedByThem);
    this.declinedByMe = prints(saved?.declinedByMe);
  }

  private save(): void {
    const file = this.file();
    if (file) writeJson(file, { always: this.always, declinedByThem: this.declinedByThem, declinedByMe: this.declinedByMe });
  }
}
