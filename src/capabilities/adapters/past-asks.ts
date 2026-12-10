import { stat } from 'node:fs/promises';
import { setImmediate as breathe } from 'node:timers/promises';
import { type Ask, AskReader } from '../domain/ask.js';
import { readClaudeAsks, readCodexAsks } from '../domain/ask-transcript.js';
import { ASKS_DAYS } from './ask-file.js';
import { linesFrom } from './line-file.js';
import { transcriptFiles } from './transcript-files.js';

/**
 * The asks in your past conversations, so the comparison has numbers on its first day. A file that
 * changed is read again from its start: which words led to a call is said before it, and the log
 * counts each call once.
 */
export interface PastAsksDeps {
  readonly claudeHome: string;
  readonly codexHome: string;
  readonly servers: () => readonly string[];
  readonly projectOf: (cwd: string) => string | undefined;
  /** The record of used capabilities has this call: it's one of your own runs'. A friend's run leaves a transcript here too. */
  readonly yours: (call: string) => boolean;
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
      const reader = new AskReader({ runtime });
      try {
        for await (const part of linesFrom(file, 0)) {
          for (const text of part.lines) {
            const line = read(text, servers);
            if (!line) continue;
            if (line.cwd && line.cwd !== place) {
              place = line.cwd;
              reader.moved({ runtime, project: this.deps.projectOf(line.cwd) ?? line.cwd });
            }
            for (const event of line.events) {
              for (const ask of reader.take(event)) {
                const calls = ask.calls.filter((c) => this.deps.yours(c.call));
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
