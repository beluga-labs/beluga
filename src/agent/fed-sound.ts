import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { shellQuote } from './terminal-hook.js';

/**
 * Sound that comes from the phone, for Claude Code's own dictation (claude-voice.ts). Claude Code
 * records with its built-in recorder, or, where that can't load, with SoX's `rec` from the PATH. For
 * the phone it runs in a macOS sandbox that keeps its built-in recorder from loading and denies it
 * the microphone, and `rec` is a script of ours that plays what the phone sent. So this computer's
 * microphone never opens, and Claude Code still talks to Anthropic itself: Beluga sees no sign-in.
 *
 * The sound is 16 kHz 16-bit mono, as `rec` is asked for, in a file only you can read that goes with
 * the dictation.
 */

const SANDBOX = '/usr/bin/sandbox-exec';
const PROFILE = '(version 1)(allow default)(deny device-microphone)(deny file-map-executable (regex #"\\.node$"))';

/** Only a Mac has the sandbox that keeps the microphone closed. */
export const canFeedSound = (): boolean => process.platform === 'darwin' && existsSync(SANDBOX);

export class FedSound {
  private readonly file: string;
  private readonly pidFile: string;
  /** How much of the file Claude Code had when it was last seen recording. */
  private heard = 0;
  private size = 0;

  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = path.join(dir, 'sound');
    this.pidFile = path.join(dir, 'pid');
    writeFileSync(this.file, '', { mode: 0o600 });
    // Claude Code asks both for their version before it records.
    const script = `#!/bin/sh\n[ "$1" = --version ] && exit 0\necho $$ > ${shellQuote(this.pidFile)}\nexec /usr/bin/tail -c +1 -f ${shellQuote(this.file)}\n`;
    for (const name of ['rec', 'sox']) writeFileSync(path.join(dir, name), script, { mode: 0o700 });
  }

  /** The command, kept from the microphone. */
  wrap(command: string, args: readonly string[]): { readonly shell: string; readonly args: string[] } {
    return { shell: SANDBOX, args: ['-p', PROFILE, command, ...args] };
  }

  /** The PATH with our `rec` first. */
  pathWith(rest: string | undefined): string {
    return [this.dir, rest].filter(Boolean).join(path.delimiter);
  }

  write(pcm: Uint8Array): void {
    appendFileSync(this.file, pcm);
    this.size += pcm.length;
  }

  /** It records: what's here so far has reached it. */
  reached(): void {
    this.heard = this.size;
  }

  /** It stopped by itself and is about to record again: only what it hasn't heard is played. */
  again(): void {
    const rest = readFileSync(this.file).subarray(this.heard);
    this.endPlayer();
    writeFileSync(this.file, rest);
    this.size = statSync(this.file).size;
    this.heard = 0;
  }

  /** `rec` outlives a Claude Code that was killed: it's waiting for more sound. */
  private endPlayer(): void {
    try {
      const pid = Number(readFileSync(this.pidFile, 'utf8'));
      if (pid > 1) process.kill(pid, 'SIGTERM');
    } catch {
      // It never started, or it's gone.
    }
    rmSync(this.pidFile, { force: true });
  }

  close(): void {
    this.endPlayer();
    rmSync(this.dir, { recursive: true, force: true });
  }
}
