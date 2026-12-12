import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as breathe } from 'node:timers/promises';
import { type FileState, ImportState } from './adapters/import-state.js';
import { linesFrom, readsZstd } from './adapters/line-file.js';
import { CLAUDE_KEEPS_DAYS } from './adapters/claude-keeps.js';
import { type LineReader, type TranscriptEvent, type TranscriptPlace, readClaudeLine, readCodexLine } from './domain/transcript.js';
import type { SkillBook } from './domain/skill-book.js';
import { type CapabilityUse, useOf, useOfSkill } from './domain/use.js';
import type { LoadLog } from './ports/load-log.js';
import type { UseLog } from './ports/use-log.js';

/**
 * Reads your past Claude and Codex conversations into the record of used capabilities, so the
 * report has numbers on its first day, and again now and then for the ones that ran outside
 * Beluga. One file at a time, in the background, going on where it stopped. A call the live record
 * has, or one a continued conversation copied, counts once: they share its id.
 */

export interface ImporterDeps {
  readonly log: UseLog;
  /** What those conversations were given. */
  readonly loads: LoadLog;
  /** Claude Code's folder (~/.claude) and Codex's (~/.codex). */
  readonly claudeHome: string;
  readonly codexHome: string;
  /** Where it keeps how far it read; null: only in memory. */
  readonly stateFile: string | null;
  readonly servers: () => readonly string[];
  /** Codex's skills, by the files it opens. */
  readonly skills: SkillBook;
  readonly projectOf: (cwd: string) => string | undefined;
  /** Your names. None known yet: it waits, as it couldn't tell your turns from a friend's. */
  readonly you: () => readonly string[];
  /** How many days Claude Code keeps a conversation (its own default when unset). */
  readonly claudeKeepsDays?: () => number;
  readonly now?: () => number;
}

const DAY = 86_400_000;
/** How far apart the live record and the transcript may put one call. */
const SAME_CALL_MS = 60_000;

/** Saved at least this often within one long file, so a restart doesn't start it over. */
const SAVE_EVERY_BYTES = 64 * 1024 * 1024;

interface Source {
  readonly runtime: 'claude' | 'codex';
  readonly file: string;
  /** Its name without `.zst`: compressing a file doesn't make it another one. */
  readonly name: string;
  /** Claude: the conversation whose sub-agent's file this is, by its name. */
  readonly parent?: string;
  readonly read: LineReader;
}

export class TranscriptImporter {
  private readonly state: ImportState;
  private going?: Promise<void>;
  private stopped = false;
  /** A whole import ended since the start. */
  private done = false;

  constructor(private readonly deps: ImporterDeps) {
    this.state = new ImportState(deps.stateFile);
    // The record was deleted: how far it was read says nothing any more.
    if (!deps.log.all().length && !deps.log.from) this.state.clear();
  }

  /** The first import is still going (the report says its numbers are not all there yet). */
  get importing(): boolean {
    return !this.done;
  }

  /** Since when the record has all that this agent used (undefined: its conversations aren't read yet). */
  coversFrom(runtime: string): number | undefined {
    return this.state.coversFrom(runtime);
  }

  /** Read what's new; while one is going, that one. Never throws. */
  run(): Promise<void> {
    this.going ??= this.importAll()
      .then((all) => void (this.done ||= all))
      .catch(() => undefined)
      .finally(() => (this.going = undefined));
    return this.going;
  }

  stop(): void {
    this.stopped = true;
  }

  /** → whether it read them all. */
  private async importAll(): Promise<boolean> {
    if (!this.deps.you().length) return false;
    const sources = await this.sources();
    if (sources.some((s) => s.runtime === 'codex')) await this.deps.skills.refresh();
    this.state.keepOnly(new Set(sources.map((s) => s.name)));
    for (const source of sources) {
      if (this.stopped) return false;
      await this.importFile(source).catch(() => undefined);
    }
    if (this.stopped) return false;
    this.state.cleaning = false;
    this.cover(sources);
    this.save();
    return true;
  }

  private cover(sources: readonly Source[]): void {
    const now = (this.deps.now ?? Date.now)();
    for (const runtime of ['claude', 'codex'] as const) {
      const first = sources.reduce((at, s) => (s.runtime === runtime ? Math.min(at, this.state.get(s.name)?.first ?? at) : at), now);
      // Codex keeps its conversations.
      const reach = runtime === 'claude' ? now - (this.deps.claudeKeepsDays?.() ?? CLAUDE_KEEPS_DAYS) * DAY : 0;
      this.state.cover(runtime, { first, reach, now });
    }
  }

  private async importFile(source: Source): Promise<void> {
    const st = await stat(source.file);
    const had = this.state.get(source.name);
    if (had && had.size === st.size && had.mtime === st.mtimeMs) return;
    const plain = !source.file.endsWith('.zst');
    // Shorter than what was read: another file under the same name.
    const from = had && !(plain && st.size < had.next) ? had.next : 0;
    const { next: _next, size: _size, mtime: _mtime, first: began, ...was } = from && had ? had : { next: 0, size: 0, mtime: 0 };
    const started = source.parent ? this.state.get(source.parent) : undefined;
    let place: TranscriptPlace = { ...was, ...(source.parent ? { parent: source.parent, theirs: was.theirs ?? (!started || started.mixed === true), ...(started ? { theirPrompts: started.theirPrompts ?? [] } : {}) } : {}) };
    let next = from;
    let saved = from;
    let first = began;
    const keep = (seen: Pick<FileState, 'size' | 'mtime'>): void => this.state.set(source.name, { next, ...seen, ...(first !== undefined ? { first } : {}), ...place });
    const using = { servers: this.deps.servers(), home: os.homedir(), you: this.deps.you() };
    for await (const part of linesFrom(source.file, from)) {
      for (const line of part.lines) {
        first ??= timeOf(line);
        const read = source.read(line, place, using);
        place = read.place;
        for (const event of read.events) this.keep(event, source.runtime, place);
      }
      next = part.next;
      if (next - saved >= SAVE_EVERY_BYTES) {
        // Not read to its end: no size, so it's opened again.
        keep({ size: -1, mtime: 0 });
        this.save();
        saved = next;
      }
      if (this.stopped) return void (keep({ size: -1, mtime: 0 }), this.save());
      await breathe();
    }
    keep({ size: st.size, mtime: st.mtimeMs });
  }

  private keep(event: TranscriptEvent, runtime: Source['runtime'], place: TranscriptPlace): void {
    const { log } = this.deps;
    const theirs = event.type !== 'end' && this.isTheirs(runtime, place);
    const put = (use: CapabilityUse): void => {
      if (!theirs) log.put(use);
      else if (this.state.cleaning) log.leaveOut(use.call);
    };
    if (event.type === 'loaded') return theirs ? undefined : this.deps.loads.add(runtime, event.loaded);
    const project = place.cwd ? (this.deps.projectOf(place.cwd) ?? place.cwd) : undefined;
    const where = { runtime, run: '', ...(project ? { project } : {}) };
    if (event.type === 'use') {
      // Claude Code sent elsewhere by your own settings: the live record has the call already, as Claude's.
      const live = event.local === undefined ? undefined : log.get(event.local);
      if (live?.capability === event.capability.id && Math.abs(live.at - event.at) < SAME_CALL_MS) return;
      return put(useOf(event.capability, event.call, event.at, event.local === undefined ? where : { ...where, runtime: 'local' }, event.end));
    }
    if (event.type === 'skill') {
      const name = (event.file ? this.deps.skills.nameOf(event.file) : undefined) ?? event.name;
      const use = name ? useOfSkill(name, event.turn, event.at, where) : undefined;
      return use && put(use);
    }
    const open = log.get(event.call);
    if (open && !open.ended) log.put({ ...open, ms: Math.max(0, event.at - open.at), size: event.size, ...(event.failed ? { error: true as const } : {}), ended: true });
  }

  /** Codex's sub-agents don't say which turn started them: theirs, when any turn of that conversation may be. */
  private isTheirs(runtime: Source['runtime'], place: TranscriptPlace): boolean {
    if (place.theirs || runtime === 'claude' || place.parent === undefined) return place.theirs === true;
    const started = this.state.ofThread(place.parent);
    return !started || started.mixed === true;
  }

  /** The uses first: how far it read is true only once they're kept. */
  private save(): void {
    const uses = this.deps.log.flush();
    const loads = this.deps.loads.flush();
    if (uses && loads) this.state.save();
  }

  private async sources(): Promise<Source[]> {
    const { claudeHome, codexHome } = this.deps;
    const claude = (await filesUnder(path.join(claudeHome, 'projects'))).filter((f) => f.endsWith('.jsonl')).map((file): Source => ({ runtime: 'claude', file, name: file, ...parentIn(file), read: readClaudeLine }));
    const rollouts = (await Promise.all(['sessions', 'archived_sessions'].map((d) => filesUnder(path.join(codexHome, d))))).flat().filter((f) => /^rollout-.*\.jsonl(\.zst)?$/.test(path.basename(f)));
    const plain = new Set(rollouts.filter((f) => f.endsWith('.jsonl')));
    const codex = rollouts
      .filter((f) => plain.has(f) || (readsZstd && !plain.has(f.slice(0, -'.zst'.length))))
      .map((file): Source => ({ runtime: 'codex', file, name: file.replace(/\.zst$/, ''), read: readCodexLine }));
    // A conversation before its sub-agents: it says whose they are. Codex names its files by their time.
    return [...claude.filter((f) => !f.parent), ...claude.filter((f) => f.parent), ...codex.sort((a, b) => (path.basename(a.name) < path.basename(b.name) ? -1 : 1))];
  }
}

/** When a line was written. */
function timeOf(line: string): number | undefined {
  const at = Date.parse(/"timestamp":\s*"([^"]+)"/.exec(line)?.[1] ?? '');
  return Number.isNaN(at) ? undefined : at;
}

/** `<conversation>/subagents/…` sits beside `<conversation>.jsonl`. */
function parentIn(file: string): { parent?: string } {
  const at = file.indexOf(`${path.sep}subagents${path.sep}`);
  return at < 0 ? {} : { parent: `${file.slice(0, at)}.jsonl` };
}

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await filesUnder(p)));
    else if (e.isFile()) out.push(p);
  }
  return out;
}
