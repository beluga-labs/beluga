import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { constants, promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { insideFolder, mentionsSecret } from '../agent/policy.js';
import { isSignInStore, signInStoreVeto } from '../agent/sign-in-stores.js';
import { type ShellRunner, keepTail, runShell } from '../core/peer-run.js';
import { expandPath } from '../core/remote-work.js';
import { isNeverSent, isSecretPath, realOf } from '../core/shares.js';
import { writeJson } from '../net/mesh/files.js';
import { THIS_COMPUTER } from '../shared/assistant.js';
import { type AskAck, type ComputerAnswer, ComputerAsk, type ComputerWant, type FactoryAlways, MAX_ASK_FILE_BYTES, MAX_ASK_SECONDS } from '../shared/computer-ask.js';
import { redactSecrets, redactTokens } from '../shared/steps.js';
import { isEnvFileName } from '../workspaces/env.js';
import { git } from '../workspaces/git.js';
import { refusedOnThisMac } from './env-send.js';
import type { FactoryChat, FactoryChats } from './factory-chats.js';

/**
 * What an agent on a factory gets of this computer (BLG-1701). It runs there for you, and asks here
 * over your app's one link. This computer decides every request by itself, as if the factory were
 * hostile and its agent told what to ask by somebody else:
 *
 * - only for a chat you wrote in from here, for a while after your last message there, never after
 *   Stop (factory-chats.ts, this computer's own record);
 * - sent without asking: your projects' names and git status, and a file that holds no secret in a
 *   project your own words mentioned in that chat;
 * - asks you first: any other file, every command. Always covers one project's files, or one exact
 *   plain command in one project, for that one factory;
 * - never, and never asked: keys, sign-ins, .env files (they have their own ask), git's own files,
 *   Beluga's folder. By the path named and by where it really leads, before the ask and at the read.
 */

/** How long a card waits for you before the agent goes on without it. */
export const ANSWER_MS = 5 * 60_000;
const DEFAULT_SECONDS = 60;
const MAX_WAITING = 3;
const MAX_AT_ONCE = 6;
/** What one message of yours lets its agent take, asked or not. */
const PER_MESSAGE = { requests: 200, bytes: 20 * 1024 * 1024 } as const;
const MAX_LISTED = 500;
const MAX_PROJECTS = 100;
const MAX_CHANGED = 30;
const GIT_MS = 4_000;
/** Only messages you sent make one, so a factory can't push yours out. */
const KEPT_SPENT = 1000;

/** Characters that hide or reorder what a card shows: control, zero-width, bidi. */
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]| {8}/u;
/** What makes a command more than one plain program and its words: no Always for it. */
const SHELL_SYNTAX = /[;|&<>()!#]/;
/** What the shell replaces before it runs: the card would show other words than the ones that run. */
const EXPANDS = /[$`*?[\]{}\\]/;
/** Password stores and browsers' sign-ins the path checks elsewhere don't name. */
const SIGN_INS = /(^|[\\/])(\.password-store|\.mozilla|\.terraform\.d|\.vault-token|\.claude\.json|share[\\/]keyrings)([\\/]|$)|(^|[\\/])(login data|cookies(\.sqlite)?|logins\.json|key[34]\.db)$|(^|[\\/])\.(cargo|gem)[\\/]credentials/i;
/** More of what is a key, a sign-in or a .env by another spelling (a backup, a copy). */
const SECRET_NAME = /^(\.env(?!\.(example|sample|template|dist|defaults)$).*|\.dev\.vars.*|id_(rsa|ed25519|ecdsa|dsa)(?!\.pub$).*|[._]netrc|\.htpasswd|kubeconfig.*)$/i;
/** A file whose name says it often holds a secret: always asked for, with no Always. */
const OFTEN_SECRET = /secret|credential|password|passwd|private|service[-_]?account|\.tfstate|\.tfvars|^\.yarnrc|^env\.(?![cm]?[jt]sx?$|d\.ts$)|\.(sqlite3?|db|sql|dump|bak|log|har)$/i;
/** `password = "…"`, `API_KEY=…` with a value written out: the same. */
const WRITTEN_SECRET = /(?:password|passwd|secret|token|api[_-]?key)["']?\s*[:=]\s*["'][^"'\s]{6,}["']|^[ \t]*(?:export )?\w{0,60}(?:TOKEN|SECRET|PASSWORD|KEY)=\S{6,}/im;
const SIGN_IN_COMMAND = /\bsecurity\s+(find|dump|export)|\bgh\s+auth\s+token|\bgit\s+credential|\bop\s+(read|item)|\bpass\s+show/i;

export interface AskCard {
  readonly title: string;
  /** Exactly the path or the command. */
  readonly detail: string;
  readonly why: string;
  /** Offers Always for this project. */
  readonly project?: string;
  readonly factory: { readonly id: string; readonly name: string; readonly chat: string };
}

interface Project {
  readonly name: string;
  readonly root: string;
}

/** Where a path really is: the innermost project it is in, and that project's real folder. */
interface Place {
  readonly real: string;
  readonly project?: Project;
  readonly root?: string;
}

export interface FactoryAsksDeps {
  readonly chats: Pick<FactoryChats, 'turn' | 'stopped' | 'forget'>;
  readonly projects: () => readonly Project[];
  readonly factoryName: (id: string) => string;
  /** Your answer on a card; `signal` takes the card back (then the answer is no). */
  readonly ask: (card: AskCard, signal: AbortSignal) => Promise<'yes' | 'no' | 'project'>;
  /** Where Always is kept. */
  readonly file: string;
  readonly run?: ShellRunner;
  readonly home?: string;
  readonly answerMs?: number;
  /** Paths and commands only, never what a file holds. */
  readonly log?: (line: string) => void;
}

/** One factory's link, as member-link.ts hands its requests over. */
export interface AskPort {
  readonly heard: (id: string, ask: unknown, reply: AskReply) => void;
  readonly stop: (id: string) => void;
  /** The link went: whatever waits or runs for it ends. */
  readonly gone: () => void;
}
export interface AskReply {
  readonly ack: (state: AskAck) => void;
  readonly answer: (answer: ComputerAnswer) => void;
}

interface Job {
  readonly factory: string;
  readonly chat: string;
  readonly turn: FactoryChat;
  readonly signal: AbortSignal;
  readonly asking: () => void;
}
interface Live {
  readonly factory: string;
  readonly chat: string;
  readonly stop: AbortController;
}
interface Spent {
  readonly requests: number;
  readonly bytes: number;
  readonly declined: ReadonlySet<string>;
}

const Always = z.object({ id: z.string(), factory: z.string(), factoryName: z.string(), root: z.string(), project: z.string(), command: z.string().optional() });
const Kept = z.object({ v: z.literal(1), always: z.array(Always).max(1000) });

const refused = (text: string): ComputerAnswer => ({ state: 'refused', text });
const sent = (text: string): ComputerAnswer => ({ state: 'sent', text });
const SECRET = `Refused: keys, sign-ins, .env files, git’s own files and Beluga’s folder never leave ${THIS_COMPUTER} this way. Nobody was asked. Go on without it.`;
const BUSY = 'Other requests wait for the user’s answer. Go on, and ask again later.';
const NOT_THERE = 'There is no file or folder there that can be sent.';

/** Never sent, by this path as it is written. `within`: judged from its project's folder. */
function neverSent(abs: string, within?: string): boolean {
  const own = within ? path.relative(within, abs) : abs;
  const name = path.basename(abs);
  return isEnvFileName(name) || /\.env$/i.test(name) || SECRET_NAME.test(name) || isSecretPath(abs) || isNeverSent(abs) || isSignInStore(abs) || refusedOnThisMac(own) !== undefined || SIGN_INS.test(own) || own.split(/[\\/]/).some((s) => /^\.(git|beluga|klaude?)$/i.test(s.replace(/[. ]+$/, '')));
}

/**
 * A command that names what never leaves, by any of its words and where each leads. It can only judge
 * the words: a program allowed to run reads what it likes, and the card says so.
 */
function secretCommand(command: string, cwd: string, home: string): boolean {
  if (mentionsSecret(command.toLowerCase()) || SIGN_IN_COMMAND.test(command) || signInStoreVeto('Bash', { command }, cwd)) return true;
  const split = (text: string): string[] => text.split(/[\s=:;|&<>()`,]+/).filter(Boolean);
  // With the quotes as they are taken out by the shell, and as they split it.
  const words = new Set([...split(command.replace(/['"]/g, '')), ...split(command.replace(/['"]/g, ' '))]);
  for (const w of words) {
    const abs = /^~([\\/]|$)/.test(w) ? expandPath(w, home) : path.resolve(cwd, w);
    // Its links followed as far as it exists: a file not there yet may be by the time it runs.
    const real = realOf(abs);
    if ([abs, real].some((p) => neverSent(p, insideFolder(cwd, p) ? cwd : undefined))) return true;
  }
  return false;
}

export class FactoryAsks {
  private readonly live = new Map<string, Live>();
  private readonly spent = new Map<string, Spent>();
  private waiting = new Map<string, number>();

  constructor(private readonly deps: FactoryAsksDeps) {}

  port(factory: string): AskPort {
    const key = (id: string): string => `${factory} ${id}`;
    return {
      heard: (id, ask, reply) => void this.take(factory, key(id), ask, reply),
      stop: (id) => this.live.get(key(id))?.stop.abort(),
      gone: () => this.end((l) => l.factory === factory),
    };
  }

  /** You pressed Stop in that chat (none: everywhere on that factory): nothing more for it until you write there again. */
  stopped(factory: string, chat?: string): void {
    this.deps.chats.stopped(factory, chat);
    this.end((l) => l.factory === factory && (chat === undefined || l.chat === chat));
  }

  /** You left the factory: its chats and its Always go. */
  left(factory: string): void {
    this.end((l) => l.factory === factory);
    this.deps.chats.forget(factory);
    if (this.always().some((a) => a.factory === factory)) this.keepOnly((a) => a.factory !== factory);
  }

  always(): FactoryAlways[] {
    try {
      const kept = Kept.safeParse(JSON.parse(readFileSync(this.deps.file, 'utf8')));
      return kept.success ? kept.data.always : [];
    } catch {
      return [];
    }
  }

  /** Take an Always back → the ones left. */
  forget(id: string): FactoryAlways[] {
    return this.keepOnly((a) => a.id !== id);
  }

  private keepOnly(which: (a: FactoryAlways) => boolean): FactoryAlways[] {
    const left = this.always().filter(which);
    writeJson(this.deps.file, { v: 1, always: left });
    return left;
  }

  private end(which: (l: Live) => boolean): void {
    for (const l of [...this.live.values()]) if (which(l)) l.stop.abort();
  }

  private async take(factory: string, key: string, raw: unknown, reply: AskReply): Promise<void> {
    const parsed = ComputerAsk.safeParse(raw);
    if (!parsed.success) return reply.answer(refused('That is not something this computer can be asked.'));
    const { chat, want } = parsed.data;
    const turn = this.deps.chats.turn(factory, chat);
    if (!turn) return reply.answer({ state: 'not_here', text: '' });
    if (this.live.has(key) || [...this.live.values()].filter((l) => l.factory === factory).length >= MAX_AT_ONCE) return reply.answer(refused('Too many requests at once. Wait for the ones before it.'));
    const stop = new AbortController();
    this.live.set(key, { factory, chat, stop });
    reply.ack('working');
    let answer: ComputerAnswer;
    try {
      const over = this.count(factory, chat, turn, 1, 0);
      answer = over ?? (await this.decide(want, { factory, chat, turn, signal: stop.signal, asking: () => reply.ack('asking') }));
      if (answer.state === 'sent') answer = this.count(factory, chat, turn, 0, Buffer.byteLength(answer.text)) ?? answer;
    } catch (err) {
      this.deps.log?.(`factory asks: ${err instanceof Error ? err.message : String(err)}`);
      answer = refused('That could not be read there.');
    } finally {
      this.live.delete(key);
    }
    // Stopped, or the link went, while it was answered: nothing goes.
    if (stop.signal.aborted) answer = { state: 'declined', text: 'Stopped.' };
    this.deps.log?.(`factory asks: ${this.deps.factoryName(factory)}, ${chat}: ${want.kind}${want.kind === 'read' ? ` ${want.path}` : want.kind === 'run' ? ` ${want.command}` : ''}: ${answer.state}`);
    reply.answer(answer);
  }

  private decide(want: ComputerWant, job: Job): Promise<ComputerAnswer> {
    if (want.kind === 'projects') return this.projects(job);
    return want.kind === 'read' ? this.read(want, job) : this.command(want, job);
  }

  /** Count what a message's agent took; past its limit, why it gets no more. */
  private count(factory: string, chat: string, turn: FactoryChat, requests: number, bytes: number): ComputerAnswer | undefined {
    const now = this.spentOf(factory, chat, turn);
    const next = { ...now, requests: now.requests + requests, bytes: now.bytes + bytes };
    this.keepSpent(factory, chat, turn, next);
    if (next.requests <= PER_MESSAGE.requests && next.bytes <= PER_MESSAGE.bytes) return undefined;
    return refused('This message’s agent has taken as much from that computer as one message allows. The user’s next message allows more.');
  }

  /** Kept per message, so a request still waiting from an older one never resets the newer one's. */
  private spentOf(factory: string, chat: string, turn: FactoryChat): Spent {
    return this.spent.get(`${factory} ${chat} ${turn.at}`) ?? { requests: 0, bytes: 0, declined: new Set() };
  }

  private keepSpent(factory: string, chat: string, turn: FactoryChat, spent: Spent): void {
    const key = `${factory} ${chat} ${turn.at}`;
    this.spent.delete(key);
    this.spent.set(key, spent);
    if (this.spent.size > KEPT_SPENT) this.spent.delete(this.spent.keys().next().value!);
  }

  // ---- names and git status

  private async projects(job: Job): Promise<ComputerAnswer> {
    const all = this.deps.projects().filter((p) => p.root).slice(0, MAX_PROJECTS);
    const lines = await Promise.all(all.map((p) => this.status(p, job.turn.mentioned.includes(p.root))));
    return sent(lines.join('\n') || 'No projects.');
  }

  private async status(p: Project, mentioned: boolean): Promise<string> {
    const name = `${p.name}${mentioned ? ' (mentioned in this chat)' : ''}`;
    const out = await git(p.root, ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', 'status', '--porcelain', '--branch', '--ignore-submodules=all'], GIT_MS).catch(() => undefined);
    if (out === undefined) return `${name}: no git status`;
    const [head = '', ...files] = out.split('\n').filter(Boolean);
    const line = `${name}: ${head.replace(/^## /, '')}, ${files.length ? `${files.length} changed` : 'clean'}`;
    if (!mentioned) return line;
    const shown = files.filter((f) => !neverSent(path.join(p.root, f.slice(3).replace(/^"|"$/g, '')), p.root)).slice(0, MAX_CHANGED);
    return [line, ...shown.map((f) => `  ${f}`)].join('\n');
  }

  // ---- a file or a folder

  private async read(want: Extract<ComputerWant, { kind: 'read' }>, job: Job): Promise<ComputerAnswer> {
    if (HIDDEN.test(want.path)) return refused('That path has characters that can’t be shown.');
    const home = this.deps.home ?? os.homedir();
    const whole = path.isAbsolute(want.path) || /^~([\\/]|$)/.test(want.path);
    const named = whole ? undefined : this.projectFor(want.project, job.turn);
    if (named && 'state' in named) return named;
    const abs = named ? path.resolve(named.root, want.path) : expandPath(want.path, home);
    const at = await this.placeOf(abs);
    if (!at) return refused(neverSent(abs, this.around(abs)?.root) ? SECRET : this.full(job.factory) ? BUSY : NOT_THERE);
    if (this.secret(abs, at)) return refused(SECRET);
    const sensitive = at.project !== undefined && (await this.sensitive(at));
    const free = at.project !== undefined && job.turn.mentioned.includes(at.project.root);
    if (sensitive || (!free && !this.allowed(job.factory, at.project, undefined))) {
      const covers = sensitive ? undefined : at.project;
      const name = this.deps.factoryName(job.factory);
      const no = await this.confirm(`read ${at.real}`, job, {
        title: `The agent on ${name} wants to read a file on ${THIS_COMPUTER}`,
        detail: at.real === abs ? abs : `${at.real}\n(asked for as ${abs})`,
        why: `It works in your chat there. What is sent stays in that chat, for everyone on ${name} who can open it.${sensitive ? ' It looks like it holds a secret.' : covers ? ` Always covers the files of ${covers.name} that hold no secrets.` : ''}`,
        ...(covers ? { project: covers.name } : {}),
        factory: { id: job.factory, name, chat: job.chat },
      }, covers ? { root: covers.root, project: covers.name } : undefined);
      if (no) return no;
    }
    return this.contents(abs, at);
  }

  /** A file of a project that may hold a secret, by its name or its words: asked for, whatever else would send it. */
  private async sensitive(at: Place): Promise<boolean> {
    const info = await fs.lstat(at.real);
    if (!info.isFile()) return false;
    if (OFTEN_SECRET.test(path.relative(at.root ?? '', at.real)) && !/\.([cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|css|html|mdx?)$/i.test(at.real)) return true;
    const file = await fs.open(at.real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const buffer = Buffer.alloc(Math.min(info.size, MAX_ASK_FILE_BYTES));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      const text = buffer.subarray(0, bytesRead).toString('utf8');
      return WRITTEN_SECRET.test(text) || redactTokens(text) !== text;
    } finally {
      await file.close();
    }
  }

  /** Read now: the same place as was decided on, opened without following a link, and checked once open. */
  private async contents(abs: string, at: Place): Promise<ComputerAnswer> {
    const { real } = at;
    if ((await fs.realpath(abs).catch(() => undefined)) !== real || this.secret(abs, at)) return refused(NOT_THERE);
    const info = await fs.lstat(real);
    if (info.isDirectory()) return this.folder(at);
    if (!info.isFile()) return refused(NOT_THERE);
    const file = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const st = await file.stat();
      const again = await fs.realpath(real);
      const there = await fs.stat(again);
      if (!st.isFile() || again !== real || there.ino !== st.ino || there.dev !== st.dev) return refused(NOT_THERE);
      const buffer = Buffer.alloc(Math.min(st.size, MAX_ASK_FILE_BYTES));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      const text = textOf(buffer.subarray(0, bytesRead), st.size > bytesRead);
      if (text === undefined) return refused('That is not a text file. Only text is sent.');
      const safe = redactTokens(text);
      const notes = [...(st.size > bytesRead ? [`the first ${Math.round(bytesRead / 1024)} KB of ${Math.round(st.size / 1024)} KB`] : []), ...(safe === text ? [] : ['keys and tokens in it left out'])];
      return sent(notes.length ? `[${notes.join('; ')}]\n${safe}` : safe);
    } finally {
      await file.close();
    }
  }

  private async folder({ real, root }: Place): Promise<ComputerAnswer> {
    const entries = await fs.readdir(real, { withFileTypes: true });
    const names = entries.filter((e) => !neverSent(path.join(real, e.name), root)).map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort();
    const more = names.length - MAX_LISTED;
    return sent([...names.slice(0, MAX_LISTED), ...(more > 0 ? [`… and ${more} more`] : [])].join('\n') || '(empty)');
  }

  // ---- a command

  private async command(want: Extract<ComputerWant, { kind: 'run' }>, job: Job): Promise<ComputerAnswer> {
    const { command } = want;
    if (HIDDEN.test(command)) return refused('Give one command on one line, with no hidden characters.');
    const project = this.projectFor(want.project, job.turn);
    if ('state' in project) return project;
    const cwd = await fs.realpath(project.root).catch(() => undefined);
    if (!cwd || isSecretPath(cwd)) return refused(NOT_THERE);
    if (EXPANDS.test(command)) return refused('Write the command out in full: no $, *, ?, [ ], { }, backquotes or backslashes, so the user sees exactly what runs.');
    if (secretCommand(command, cwd, this.deps.home ?? os.homedir())) return refused(SECRET);
    if (!this.allowed(job.factory, project, command)) {
      const name = this.deps.factoryName(job.factory);
      const plain = !SHELL_SYNTAX.test(command);
      const no = await this.confirm(`run ${project.root} ${command}`, job, {
        title: `The agent on ${name} wants to run a command in ${project.name} on ${THIS_COMPUTER}`,
        detail: command,
        why: `It runs in ${project.root}, as you: it can read whatever you can, also keys and .env files. Its output goes to your chat there, for everyone on ${name} who can open it.${plain ? ' Always covers exactly this command, in this project.' : ''}`,
        ...(plain ? { project: project.name } : {}),
        factory: { id: job.factory, name, chat: job.chat },
      }, plain ? { root: project.root, project: project.name, command } : undefined);
      if (no) return no;
    }
    const seconds = Math.min(MAX_ASK_SECONDS, want.timeoutSec ?? DEFAULT_SECONDS);
    const res = await (this.deps.run ?? runShell)(command, cwd, seconds * 1000, job.signal);
    const kept = keepTail(res.output);
    const head = res.timedOut ? `Stopped after ${seconds} s` : `Exit code ${res.exitCode ?? '?'}`;
    return sent(`${head}${res.truncated || kept.truncated ? ' (the end of a long output)' : ''}\n${redactSecrets(kept.text) || '(no output)'}`);
  }

  // ---- asking you

  /** Undefined: you allowed it. Else what the agent hears. */
  private async confirm(what: string, job: Job, card: AskCard, always: Pick<FactoryAlways, 'root' | 'project' | 'command'> | undefined): Promise<ComputerAnswer | undefined> {
    const said = this.spentOf(job.factory, job.chat, job.turn);
    if (said.declined.has(what)) return { state: 'declined', text: 'The user declined this already. Do not ask again; go on without it.' };
    if (this.full(job.factory)) return refused(BUSY);
    this.waiting = new Map(this.waiting).set(job.factory, (this.waiting.get(job.factory) ?? 0) + 1);
    const late = AbortSignal.timeout(this.deps.answerMs ?? ANSWER_MS);
    try {
      job.asking();
      const answer = await this.deps.ask(card, AbortSignal.any([job.signal, late]));
      if (answer === 'no' && late.aborted) return { state: 'unanswered', text: 'The user has not answered. Go on without it, and say what is missing.' };
      if (answer === 'no') {
        const at = this.spentOf(job.factory, job.chat, job.turn);
        if (!job.signal.aborted) this.keepSpent(job.factory, job.chat, job.turn, { ...at, declined: new Set([...at.declined, what]) });
        return { state: 'declined', text: 'The user declined. Go on without it.' };
      }
      // Stopped, or too long after your message, by the time you said yes.
      if (job.signal.aborted || !this.deps.chats.turn(job.factory, job.chat)) return { state: 'declined', text: 'Stopped.' };
      if (answer === 'project' && always) this.keep({ factory: job.factory, factoryName: card.factory.name, ...always });
      return undefined;
    } finally {
      this.waiting = new Map(this.waiting).set(job.factory, (this.waiting.get(job.factory) ?? 1) - 1);
    }
  }

  private full(factory: string): boolean {
    return (this.waiting.get(factory) ?? 0) >= MAX_WAITING;
  }

  private allowed(factory: string, project: Project | undefined, command: string | undefined): boolean {
    return project !== undefined && this.always().some((a) => a.factory === factory && a.root === project.root && a.command === command);
  }

  private keep(a: Omit<FactoryAlways, 'id'>): void {
    const id = createHash('sha256').update(JSON.stringify([a.factory, a.root, a.command ?? null])).digest('hex').slice(0, 24);
    writeJson(this.deps.file, { v: 1, always: [...this.always().filter((x) => x.id !== id), { id, ...a }] });
  }

  // ---- where things are

  /** The project named, or the only one this chat mentioned. */
  private projectFor(name: string | undefined, turn: FactoryChat): Project | ComputerAnswer {
    const all = this.deps.projects().filter((p) => p.root);
    const found = name ? all.filter((p) => p.name.toLowerCase() === name.toLowerCase()) : all.filter((p) => turn.mentioned.includes(p.root));
    if (found.length === 1) return found[0]!;
    return refused(name && !found.length ? `There is no project called “${name}” there. Call it with no arguments for the projects.` : 'Say which project.');
  }

  /** Where it really is, and the project it is in (the innermost); undefined: not there. */
  private async placeOf(abs: string): Promise<Place | undefined> {
    const real = await fs.realpath(abs).catch(() => undefined);
    if (!real) return undefined;
    const roots = await Promise.all(this.deps.projects().filter((p) => p.root).map(async (p) => ({ p, root: await fs.realpath(p.root).catch(() => undefined) })));
    const project = roots.filter((r): r is typeof r & { root: string } => r.root !== undefined && insideFolder(r.root, real)).sort((a, b) => b.root.length - a.root.length)[0];
    return { real, ...(project ? { project: project.p, root: project.root } : {}) };
  }

  private around(abs: string): Project | undefined {
    return this.deps.projects().filter((p) => p.root && insideFolder(p.root, abs)).sort((a, b) => b.root.length - a.root.length)[0];
  }

  /** Secret by the path named, or by where it leads. */
  private secret(abs: string, at: Place): boolean {
    return neverSent(abs, this.around(abs)?.root) || neverSent(at.real, at.root);
  }
}

/** The bytes as text; undefined: they aren't. `cut`: the last character may be in pieces. */
function textOf(bytes: Buffer, cut: boolean): string | undefined {
  if (bytes.includes(0)) return undefined;
  for (let drop = 0; drop <= (cut ? 3 : 0); drop++) {
    const part = bytes.subarray(0, bytes.length - drop);
    if (isUtf8(part)) return part.toString('utf8');
  }
  return undefined;
}

/** Which FactoryAsks serves a session (the app's daemon), so the API reaches it. */
const all = new WeakMap<object, FactoryAsks>();
export const attachFactoryAsks = (session: object, asks: FactoryAsks): void => void all.set(session, asks);
export const factoryAsksOf = (session: object): FactoryAsks | undefined => all.get(session);
