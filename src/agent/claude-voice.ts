import { endTreeOf, execFile } from '../core/proc.js';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import xtermHeadless from '@xterm/headless';
import { belugaHome } from '../core/home.js';
import { PtyProcess } from '../terminal/pty-host.js';
import { childEnv } from '../terminal/pty.js';
import { claudeCodeCommand, newerVersion } from './claude-code.js';
import { canFeedSound, FedSound } from './fed-sound.js';
import { trustFolder } from './runtime/claude/terminal.js';

/**
 * Claude Code writes down what you say: Beluga runs the real `claude` in a hidden terminal, in an
 * empty folder, and uses its own voice dictation (tap mode) as you would: Space starts it, Space
 * ends it. Claude Code opens the microphone and sends the sound to Anthropic itself; Beluga never
 * sees the sign-in.
 *
 * The words come back exactly, not off the screen: Claude Code submits what it heard, and a
 * UserPromptSubmit hook keeps the words in a file and blocks the prompt, so no model ever runs.
 * The screen is read only for the words so far, and for whether it's recording.
 *
 * One process per dictation, and the next one ready behind it: opened but not listening, so it
 * listens 0.1 s after you ask (0.5 to 1.5 s without it). Only Space opens the microphone. It goes when
 * no window has asked for it for a while. A window that stops asking for the words (closed, crashed)
 * ends the one that listens.
 *
 * What you say into your phone goes the same way (`phoneClaudeVoice`), its sound fed in place of the
 * microphone (fed-sound.ts), by a ClaudeVoice of its own: neither ends the other's.
 */

/** Tap mode came with 2.1.116, a hook that runs without a shell (`args`) with this one. */
const SINCE_VERSION = '2.1.139';
const COLS = 400;
/** Room for hours of words: its box grows with them, and once its first line has scrolled away it can't be read. */
const ROWS = 500;
/** It stops by itself after a minute without words and after ten minutes: this long to say so, before it's taken for gone. */
const SAYS_WHY_MS = 2_500;
/** One that opens has this long: the first on a slow computer goes on opening behind the dictation that gave up on it. */
const OPENS_MS = 30_000;
/** A question stays on its screen: one that shows for less is still being drawn. */
const ASKS_MS = 1_500;
/** The box takes keys within this long, and shows it's recording within this long, or it isn't going to. */
const READY_MS = 8_000;
const RECORDING_MS = 4_000;
/** Its words show within this long after Space, and it submits them by itself (three or more). */
const SUBMITS_MS = 3_000;
/** Fewer words wait in the box for Return: pressed once they've stayed the same this long. */
const SETTLED_MS = 350;
/**
 * Submitted, the words come back through the hook, a program that takes seconds to start on a slow
 * computer. Less than the hook's own 10 s: past those, Claude Code would send the words to a model.
 */
const WORDS_MS = 9_000;
/** The window asks for the words a few times a second: this long without, and it's gone. */
const WINDOW_GONE_MS = 8_000;
/** After it couldn't start, the computer's own model is used at once for this long. */
const REST_MS = 10 * 60_000;
/** The same after something you can put right at once (a question answered, a microphone allowed). */
const SHORT_REST_MS = 60_000;
const STATUS_MS = 60_000;
/** The one ready goes this long after a window last asked for it (they ask every 4 minutes while you use it). */
const WAITS_MS = 10 * 60_000;
/** One this old is opened again, so it has your sign-in and settings of now. */
const OLD_MS = 60 * 60_000;
/** Told to end, Claude Code takes a while: ended for it after this long, so it can't keep the microphone. */
const ENDS_MS = 300;
/** Windows knows the terminal's process within this. */
const PID_MS = 5_000;
/** The phone's last sound reaches Claude Code within this, before Space ends it. */
const LAST_SOUND_MS = 150;
/** It says it records before it's connected: sound that came at once with the stop is lost before this long. */
const CONNECTED_MS = 2_000;

/**
 * Why a dictation gave no words. It never opened: `question` (it asks something first: its first run, the
 * folder), `not_ready` (still opening), `failed` (it ended). It opened but didn't listen, or listened and
 * returned nothing: `microphone` (not allowed), `no_sound`, `connection`, or `failed`.
 */
export type ClaudeVoiceTrouble = 'question' | 'not_ready' | 'microphone' | 'no_sound' | 'connection' | 'failed';

export type ClaudeVoiceStatus = { readonly available: boolean; readonly why?: 'signed_out' | 'not_subscription' | 'old' | 'missing' | 'computer' | ClaudeVoiceTrouble };

/** A dictation that couldn't: `why` is for the app, the message for the log. */
export class ClaudeVoiceError extends Error {
  constructor(
    readonly why: ClaudeVoiceTrouble,
    message: string,
  ) {
    super(message);
  }
}

/** What `claude auth status --json` and `claude --version` say about dictation: it needs a claude.ai sign-in. */
export function readVoiceStatus(auth: string, version: string): ClaudeVoiceStatus {
  const v = /(\d+\.\d+\.\d+)/.exec(version)?.[1];
  if (!v) return { available: false, why: 'missing' };
  if (newerVersion(SINCE_VERSION, v)) return { available: false, why: 'old' };
  try {
    const a = JSON.parse(auth) as { loggedIn?: unknown; authMethod?: unknown };
    if (a.loggedIn !== true) return { available: false, why: 'signed_out' };
    return a.authMethod === 'claude.ai' ? { available: true } : { available: false, why: 'not_subscription' };
  } catch {
    return { available: false, why: 'signed_out' };
  }
}

export interface VoiceScreen {
  /** The message box is there. */
  readonly ready: boolean;
  readonly recording: boolean;
  /** It stopped by itself and says so: Space goes on after the words it has. */
  readonly paused: boolean;
  /** What's in the message box, its lines joined. */
  readonly words: string;
  /** No message box, but a menu that waits for an answer: its first run, the folder's trust. */
  readonly asks?: true;
  /** What it says went wrong with the microphone or the connection. */
  readonly trouble?: ClaudeVoiceTrouble;
}

/** What Claude Code says when dictation can't go on. */
const TROUBLES: ReadonlyArray<readonly [RegExp, ClaudeVoiceTrouble]> = [
  [/microphone access is denied|requires microphone access/i, 'microphone'],
  [/no audio detected from|voice mode requires a microphone|voice input is failing repeatedly/i, 'no_sound'],
  [/voice connection failed/i, 'connection'],
];

const NOT_READY: VoiceScreen = { ready: false, recording: false, paused: false, words: '' };

/** Claude Code's screen, its lines from the top → what dictation needs from it. The box is the last ❯ line, down to the rule under it. */
export function readVoiceScreen(lines: readonly string[]): VoiceScreen {
  const at = lines.reduce((last, l, i) => (/^\s*❯/.test(l) ? i : last), -1);
  if (at < 0) return NOT_READY;
  const under = lines.findIndex((l, i) => i > at && /^\s*─{10,}/.test(l));
  // A menu (the trust question, a notice) has a ❯ too, but no box's rule right above it.
  const boxed = under > at && /^\s*─{10,}/.test(lines[at - 1] ?? '');
  if (!boxed) return /^\s*❯\s*\S/.test(lines[at]!) ? { ...NOT_READY, asks: true } : NOT_READY;
  const words = [lines[at]!.replace(/^\s*❯/, ''), ...lines.slice(at + 1, under)].map((l) => l.trim()).filter(Boolean).join(' ').replace(/\s*[▁-█]\s*$/, '');
  // What Claude Code says is around the box, above or below it by version and room: never the box's own words.
  const around = lines.filter((_, i) => i < at || i > under);
  // Its dot too (⏺ on a Mac, ● elsewhere), or "·" after it: an account or a folder can be called REC.
  const recording = around.some((l) => /[●⏺]\s*REC\b|\bREC\s+·/.test(l));
  // While it records, its cursor is a bar as high as your voice (▁ to █): not a word.
  // An empty box shows an example, grey: Try "fix lint errors".
  const paused = !recording && around.some((l) => /\bdictation stopped\b/i.test(l));
  const said = around.join(' ');
  const trouble = TROUBLES.find(([says]) => says.test(said))?.[1];
  return { ready: true, recording, paused, words: /^Try "/.test(words) ? '' : words, ...(trouble ? { trouble } : {}) };
}

/** The hook: keeps the prompt and blocks it. Plain Node. Whatever goes wrong, it blocks (exit 2): nothing is ever asked of a model. */
const HOOK_SCRIPT = `// Beluga: keeps the words Claude Code wrote down, and stops them from being sent to a model.
import { renameSync, writeFileSync } from 'node:fs';
let body = '';
const proc = process;
proc.stdin.setEncoding('utf8');
proc.stdin.on('data', (chunk) => (body += chunk));
proc.stdin.on('end', () => {
  try {
    const to = proc.argv[2];
    writeFileSync(to + '.part', JSON.stringify({ prompt: String(JSON.parse(body).prompt ?? '') }), { mode: 0o600 });
    renameSync(to + '.part', to);
  } catch {}
  proc.stderr.write('Written down by Beluga');
  proc.exit(2);
});
`;

/**
 * The terminal's Claude Code: only what this needs (your own settings file isn't read or changed). The
 * hook runs without a shell: on Windows that is Git Bash or, without Git, PowerShell, and no one line
 * is right in both. A hook that can't run keeps no words, and lets the prompt go to a model.
 */
export function voiceArgs(language: string, hook: { readonly command: string; readonly args: readonly string[] }): string[] {
  const settings = { voice: { enabled: true, mode: 'tap', autoSubmit: false }, voiceEnabled: true, language, hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', ...hook, timeout: 10 }] }] } };
  return ['--setting-sources', '', '--strict-mcp-config', '--tools', '', '--settings', JSON.stringify(settings)];
}

/** The daemon's log: how far a dictation came and why it stopped, never a word that was said. */
const log = (line: string): void => console.warn(`[dictation] ${line}`);

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** One dictation: its own Claude Code, from Space to its words. */
class Dictation {
  readonly since = Date.now();
  readonly id = randomBytes(9).toString('base64url');
  private readonly out: string;
  /** The phone's sound, in place of the microphone. */
  private readonly fed: FedSound | undefined;
  private readonly pty: PtyProcess;
  private readonly term = new xtermHeadless.Terminal({ cols: COLS, rows: ROWS, scrollback: 0, allowProposedApi: true });
  private asked = Date.now();
  private readonly watch: ReturnType<typeof setInterval>;
  /** Listening: only then does a window have to ask for the words. */
  private listening = false;
  /** When it last began to record. */
  private recordingAt = 0;
  closed = false;
  /** The last words in its box: they're heard, also once the box is empty again. */
  private shown = '';
  /** The hook never brought them: `shown` stands in. */
  private hookLost = false;
  /** Going on after it stopped by itself. */
  private going: Promise<boolean> | undefined;
  /** It couldn't go on. */
  private over = false;

  private readonly unfollow: () => void;

  /** The box is there, or why it isn't. */
  readonly opened: Promise<'ready' | ClaudeVoiceTrouble>;

  constructor(
    dir: string,
    readonly language: string,
    feed = false,
  ) {
    const cwd = path.join(dir, 'empty');
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    // Signed in without ever running in a terminal, it would ask for its colours first.
    trustFolder(cwd, undefined, { hasCompletedOnboarding: true });
    const script = path.join(dir, 'hook.mjs');
    writeFileSync(script, HOOK_SCRIPT, { mode: 0o600 });
    this.out = path.join(dir, `${this.id}.json`);
    this.fed = feed ? new FedSound(path.join(dir, `sound-${this.id}`)) : undefined;
    const args = voiceArgs(language, { command: process.execPath, args: [script, this.out] });
    const env = childEnv();
    this.pty = new PtyProcess({
      id: `voice-${this.id}`,
      cwd,
      ...(this.fed ? this.fed.wrap(claudeCodeCommand(), args) : { shell: claudeCodeCommand(), args }),
      // Nothing you say is kept in Claude Code's history or sessions.
      env: { ...env, CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1', ...(this.fed ? { PATH: this.fed.pathWith(env.PATH) } : {}) },
      cols: COLS,
      rows: ROWS,
    });
    this.unfollow = this.pty.onData((d) => this.term.write(d));
    this.term.onData((d) => this.pty.write(d));
    this.watch = setInterval(() => {
      if (this.listening && Date.now() - this.asked > WINDOW_GONE_MS) this.close();
    }, 1_000);
    this.watch.unref?.();
    this.opened = this.open();
  }

  get alive(): boolean {
    return !this.closed && this.pty.running;
  }

  private screen(): VoiceScreen {
    const b = this.term.buffer.active;
    const s = readVoiceScreen(Array.from({ length: ROWS }, (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) ?? '').filter((l) => l.trim()));
    if (s.words) this.shown = s.words;
    return s;
  }

  private async until(done: () => boolean, ms: number): Promise<boolean> {
    for (const end = Date.now() + ms; Date.now() < end; await wait(25)) {
      if (done()) return true;
      if (this.closed || !this.pty.running) return done();
    }
    return done();
  }

  private async open(): Promise<'ready' | ClaudeVoiceTrouble> {
    let asksSince = 0;
    let asks = false;
    await this.until(() => {
      const s = this.screen();
      asksSince = s.asks ? asksSince || Date.now() : 0;
      asks = asksSince > 0 && Date.now() - asksSince >= ASKS_MS;
      return s.ready || asks;
    }, OPENS_MS);
    if (this.alive && this.screen().ready) return 'ready';
    if (asks) return 'question';
    return this.alive ? 'not_ready' : 'failed';
  }

  /** How it ended, when it ended by itself: for the log. */
  private get ending(): string {
    const exit = this.pty.exited;
    return exit ? `, it ended with ${exit.code ?? `signal ${exit.signal ?? 'unknown'}`}` : '';
  }

  async start(): Promise<void> {
    const asked = Date.now();
    const opened = await Promise.race([this.opened, wait(READY_MS).then(() => 'not_ready' as const)]);
    const now = opened === 'ready' && !this.alive ? 'failed' : opened;
    if (now !== 'ready') throw new ClaudeVoiceError(now, `Claude Code never opened: ${now} after ${seconds(Date.now() - asked)}${this.ending}`);
    this.pty.write(' ');
    let trouble: ClaudeVoiceTrouble | undefined;
    const listens = await this.until(() => {
      const s = this.screen();
      if (!s.recording) trouble = s.trouble;
      return s.recording || Boolean(trouble);
    }, RECORDING_MS);
    if (!listens || !this.screen().recording) throw new ClaudeVoiceError(trouble ?? 'failed', `Claude Code opened but did not listen: ${trouble ?? 'it did not say why'}${this.ending}`);
    this.asked = this.recordingAt = Date.now();
    this.listening = true;
  }

  /** The words so far, and whether it still listens. When it stopped by itself, it goes on, after the words it has. */
  words(): { text: string; listening: boolean } {
    this.asked = Date.now();
    const s = this.screen();
    const alive = !this.closed && this.pty.running;
    if (s.recording) this.fed?.reached();
    if (alive && this.listening && !s.recording && !this.over && !this.going) {
      this.going = this.goOn();
      void this.going.then((on) => {
        this.over = !on;
        this.going = undefined;
      });
    }
    return { text: s.words, listening: alive && (s.recording || Boolean(this.going)) };
  }

  /** More of the phone's sound → the words so far. */
  hear(pcm: Uint8Array): { text: string; listening: boolean } {
    const now = this.words();
    if (now.listening) this.fed?.write(pcm);
    return now;
  }

  private async goOn(): Promise<boolean> {
    const says = (): boolean => this.screen().paused;
    if (!(await this.until(() => says() || this.screen().recording, SAYS_WHY_MS)) || !this.listening) return false;
    if (says()) {
      this.fed?.again();
      this.recordingAt = Date.now();
      this.pty.write(' ');
    }
    return this.until(() => this.screen().recording, RECORDING_MS);
  }

  private kept(): string | undefined {
    try {
      return (JSON.parse(readFileSync(this.out, 'utf8')) as { prompt: string }).prompt.trim();
    } catch {
      return this.hookLost ? this.shown : undefined;
    }
  }

  async stop(): Promise<{ text: string; why?: ClaudeVoiceTrouble }> {
    this.listening = false;
    const listened = Date.now() - this.recordingAt;
    await this.going;
    if (this.fed) await wait(Math.max(LAST_SOUND_MS, this.recordingAt + CONNECTED_MS - Date.now()));
    try {
      const has = (): boolean => this.kept() !== undefined;
      if (this.screen().recording) {
        this.pty.write(' ');
        let last = '';
        let since = Date.now();
        await this.until(() => {
          if (has()) return true;
          const s = this.screen();
          if (s.recording || s.words !== last) {
            last = s.words;
            since = Date.now();
          }
          // Submitted: its box is empty again, and the hook has the words.
          if (this.shown && !s.recording && !s.words) return true;
          return Boolean(last) && last.split(' ').length < 3 && Date.now() - since >= SETTLED_MS;
        }, SUBMITS_MS);
      }
      // One or two words, or it had stopped by itself: they wait in the box for Return.
      if (!has() && (this.screen().words || this.shown)) {
        if (this.screen().words) this.pty.write('\r');
        this.hookLost = !(await this.until(has, WORDS_MS));
      }
      const text = this.kept() ?? '';
      if (text) return { text };
      const s = this.screen();
      const why = s.trouble ?? (s.words || !this.alive ? 'failed' : 'no_sound');
      log(`Claude Code listened for ${seconds(listened)} and returned nothing: ${s.trouble ?? (s.words ? 'its words did not come back from the hook' : this.alive ? 'it heard no words' : 'it was gone')}${this.ending}`);
      return { text, why };
    } finally {
      this.close();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.listening = false;
    clearInterval(this.watch);
    this.unfollow();
    if (process.platform === 'win32') void this.endOnWindows();
    else this.end();
    this.term.dispose();
    this.fed?.close();
    for (const f of [this.out, `${this.out}.part`]) rmSync(f, { force: true });
  }

  private end(): void {
    const pid = this.pty.pid;
    this.pty.dispose();
    if (!pid) return;
    setTimeout(() => {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // It has gone by itself.
      }
    }, ENDS_MS);
  }

  /**
   * Closing the terminal there only asks its programs to end, and by the time Beluga looks for the ones that
   * stayed, their console is gone. So they are ended first, and all they started. One just opened has no
   * number yet.
   */
  private async endOnWindows(): Promise<void> {
    for (const end = Date.now() + PID_MS; this.pty.running && !this.pty.pid && Date.now() < end; ) await wait(50);
    const pid = this.pty.running ? this.pty.pid : undefined;
    if (pid) await endTreeOf(pid);
    this.pty.dispose();
  }
}

const say = (args: readonly string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile(claudeCodeCommand(), [...args], { windowsHide: true, timeout: 10_000, env: childEnv() }, (_err, stdout) => resolve(String(stdout ?? '')));
  });

export class ClaudeVoice {
  private now: Dictation | undefined;
  private next: { readonly d: Dictation; readonly timer: ReturnType<typeof setTimeout> } | undefined;
  private known: { readonly at: number; readonly status: ClaudeVoiceStatus } | undefined;
  /** Why the last one couldn't, and until when none is tried. */
  private failed: { readonly why: ClaudeVoiceTrouble; readonly until: number } | undefined;
  /** Counts starts and cancels: one cancelled before its terminal opened never opens it. */
  private turn = 0;

  constructor(
    private readonly dirOf: () => string = () => path.join(belugaHome(), 'voice', 'claude'),
    /** Its sound is given (`hear`), never this computer's microphone. */
    private readonly fed = false,
  ) {}

  async status(): Promise<ClaudeVoiceStatus> {
    if (this.fed && !canFeedSound()) return { available: false, why: 'computer' };
    if (this.failed && Date.now() < this.failed.until) return { available: false, why: this.failed.why };
    if (this.known && Date.now() - this.known.at < STATUS_MS) return this.known.status;
    // The phone has none waiting open: looking again (a second) goes on behind its words.
    const last = this.known?.status;
    const now = this.look();
    if (!this.fed || !last?.available) return now;
    void now.catch(() => undefined);
    return last;
  }

  private async look(): Promise<ClaudeVoiceStatus> {
    const [auth, version] = await Promise.all([say(['auth', 'status', '--json']), say(['--version'])]);
    const status = readVoiceStatus(auth, version);
    this.known = { at: Date.now(), status };
    return status;
  }

  /** Listening from when this answers. It throws when it can't: the computer's own model writes it down instead. */
  async start(language: string): Promise<{ id: string }> {
    const mine = ++this.turn;
    const status = await this.status();
    if (mine !== this.turn) throw new Error('Cancelled');
    if (!status.available) throw new Error(`Claude can’t write this down (${status.why})`);
    this.now?.close();
    const d = (this.now = this.takeNext(language) ?? new Dictation(this.dirOf(), language, this.fed));
    try {
      await d.start();
      this.failed = undefined;
      return { id: d.id };
    } catch (e) {
      // Cancelled while it opened isn't a failure.
      if (d.closed) throw e;
      const why = e instanceof ClaudeVoiceError ? e.why : 'failed';
      this.rest(why);
      log(e instanceof Error ? e.message : String(e));
      // Still opening (the first one on a slow computer): it goes on, for the next time you speak.
      if (why === 'not_ready' && !this.fed && this.now === d) {
        this.now = undefined;
        this.keep(d);
      } else d.close();
      throw e;
    }
  }

  private rest(why: ClaudeVoiceTrouble): void {
    this.failed = { why, until: Date.now() + (why === 'failed' ? REST_MS : SHORT_REST_MS) };
  }

  /** Ready for the next time, until nobody has asked for it for a while. One that can't open goes at once. */
  private keep(d: Dictation): void {
    if (this.next && this.next.d !== d) this.letGo(this.next.d);
    const timer = setTimeout(() => this.letGo(d), WAITS_MS);
    timer.unref?.();
    this.next = { d, timer };
    void d.opened.then((how) => {
      if (this.next?.d !== d || d.closed) return;
      if (how === 'ready') {
        if (this.failed?.why === 'not_ready') this.failed = undefined;
        return;
      }
      this.rest(how);
      log(`Claude Code never opened: ${how} after ${seconds(Date.now() - d.since)}`);
      this.letGo(d);
    });
  }

  private letGo(d: Dictation): void {
    if (this.next?.d === d) {
      clearTimeout(this.next.timer);
      this.next = undefined;
    }
    d.close();
  }

  /** The one waiting, when it's for this language and still there. */
  private takeNext(language: string): Dictation | undefined {
    const n = this.next;
    this.next = undefined;
    if (!n) return undefined;
    clearTimeout(n.timer);
    if (n.d.language === language && n.d.alive && Date.now() - n.d.since < OLD_MS) return n.d;
    n.d.close();
    return undefined;
  }

  /** You may speak soon: have one waiting, its microphone closed. Never throws; asked again, it waits longer. */
  async warm(language: string): Promise<void> {
    // The phone keeps what you say while one opens: none waits for it.
    if (this.fed) return;
    if (!(await this.status()).available) return;
    this.keep(this.takeNext(language) ?? new Dictation(this.dirOf(), language));
  }

  words(id: string): { text: string; listening: boolean } {
    return this.now?.id === id ? this.now.words() : { text: '', listening: false };
  }

  /** More sound for the one listening → its words so far; not listening: it's over. */
  hear(id: string, pcm: Uint8Array): { text: string; listening: boolean } {
    return this.now?.id === id ? this.now.hear(pcm) : { text: '', listening: false };
  }

  /** All its words; none: why. */
  async stop(id: string): Promise<{ text: string; why?: ClaudeVoiceTrouble }> {
    const d = this.now?.id === id ? this.now : undefined;
    if (!d) return { text: '' };
    const said = await d.stop();
    void this.warm(d.language).catch(() => undefined);
    return said;
  }

  /** Throw it away, also one still opening. With an id: only that one. */
  cancel(id?: string): void {
    if (id !== undefined && this.now?.id !== id) return;
    this.turn++;
    const d = this.now;
    this.now = undefined;
    if (!d || d.closed) return;
    d.close();
    void this.warm(d.language).catch(() => undefined);
  }
}

let shared: ClaudeVoice | undefined;
export const claudeVoice = (): ClaudeVoice => (shared ??= new ClaudeVoice());

let phones: ClaudeVoice | undefined;
/** What you say into your phone. */
export const phoneClaudeVoice = (): ClaudeVoice => (phones ??= new ClaudeVoice(undefined, true));
