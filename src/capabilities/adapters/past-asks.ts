import { stat } from 'node:fs/promises';
import { setImmediate as breathe } from 'node:timers/promises';
import { type Ask, type AskedCall, AskReader, callsOf } from '../domain/ask.js';
import type { CleanWords } from '../domain/clean-words.js';
import { readClaudeAsks, readCodexAsks } from '../domain/ask-transcript.js';
import { ASKS_DAYS } from './ask-file.js';
import { linesFrom } from './line-file.js';
import { transcriptFiles } from './transcript-files.js';

/**
 * The asks in your past conversations, so the comparison has numbers on its first day. A file that
 * changed is read again from its start: which words led to a call is said before it, and the log
 * counts each call once. Words of a message count only where you typed them yourself: in Claude Code's
 * and Codex's own screens. What went through Beluga before isn't sure (domain/ask-transcript.ts).
 */
export interface PastAsksDeps {
  readonly claudeHome: string;
  readonly codexHome: string;
  readonly servers: () => readonly string[];
  readonly projectOf: (cwd: string) => string | undefined;
  /** The record of used capabilities has this call: it's one of your own runs'. A friend's run leaves a transcript here too. */
  readonly yours: (call: string) => boolean;
  /** Takes out of a message what no file may keep. */
  readonly clean?: CleanWords;
  readonly now?: () => number;
}

export class PastAsks {
  private readonly seen = new Map<string, string>();

  constructor(private readonly deps: PastAsksDeps) {}

  /** What's new since the last time. `keep` says whether to go on. */
  async read(keep: (ask: Ask) => void, goOn: () => boolean): Promise<void> {
    const since = (this.deps.now ?? Date.now)() - ASKS_DAYS * 86_400_000;
    const servers = this.deps.servers();
    for (const { runtime, file, name } of await transcriptFiles(this.deps.claudeHome, this.deps.codexHome)) {
      const st = await stat(file).catch(() => undefined);
      const mark = st && `${st.size}:${st.mtimeMs}`;
      if (!st || !mark || st.mtimeMs < since || this.seen.get(name) === mark) continue;
      const read = runtime === 'claude' ? readClaudeAsks : readCodexAsks;
      let place: string | undefined;
      // Claude's lines each say it.
      let typedIn = runtime === 'claude' ? true : undefined;
      const reader = new AskReader({ runtime }, this.deps.clean);
      try {
        for await (const part of linesFrom(file, 0)) {
          for (const text of part.lines) {
            const line = read(text, servers);
            if (!line) continue;
            // A copied conversation brings its own start along: yours only when each is.
            if (line.typedIn !== undefined) typedIn = line.typedIn && typedIn !== false;
            if (line.cwd && line.cwd !== place) {
              place = line.cwd;
              reader.moved({ runtime, project: this.deps.projectOf(line.cwd) ?? line.cwd });
            }
            for (const event of line.events) {
              for (const ask of reader.take(event.type === 'said' && !typedIn ? { type: 'said', at: event.at } : event)) {
                const calls = ask.calls.flatMap((c): AskedCall[] => {
                  const [call, ...also] = callsOf(c).filter((id) => this.deps.yours(id));
                  return call ? [{ call, capability: c.capability, ...(also.length ? { also } : {}) }] : [];
                });
                if (calls.length) keep({ ...ask, calls });
              }
            }
          }
          if (!goOn()) return;
          await breathe();
        }
        this.seen.set(name, mark);
      } catch {
        // Gone or cut off meanwhile: the next time.
      }
    }
  }

  /** Read everything again the next time. */
  forget(): void {
    this.seen.clear();
  }
}
