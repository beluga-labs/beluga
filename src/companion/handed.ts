import { stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { expandHome } from '../core/home-path.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { THIS_COMPUTER } from '../shared/assistant.js';
import { formatBytes } from '../shared/format.js';
import { allowed, isTextFile } from './files.js';
import { MAX_SAVE_BYTES } from './protocol.js';
import type { ConvOutput } from './views.js';

/**
 * Files your agent gave you in a conversation (send_file to its own user, B22-133). You asked for the
 * file itself, so it goes to your phone whatever its type and under its own name, where an output goes
 * only when `isArtifact` knows its type. It is one of that conversation's outputs, in the turn that gave
 * it. Nothing is copied: the phone saves it from where it is. A secret is refused here, and again when
 * it's fetched (files.ts).
 */

const Entry = z.object({
  channel: z.string(),
  path: z.string(),
  size: z.number(),
  /** When it was given: its turn is the one that ran then (the file itself may be older). */
  ts: z.number(),
  text: z.boolean(),
});
type Entry = z.infer<typeof Entry>;

/** Remembered over all conversations (the oldest go first). */
const MAX_KEPT = 500;

export class HandedFiles {
  private list: readonly Entry[];

  /** `file`: ~/.beluga/companion/handed.json */
  constructor(private readonly file: string) {
    const parsed = z.array(Entry).safeParse(readJson(file));
    this.list = parsed.success ? parsed.data : [];
  }

  /** Give a file in a conversation; an error says why it can't go to a phone. */
  async give(channel: string, named: string): Promise<Entry> {
    const p = path.normalize(expandHome(named.trim()));
    if (!path.isAbsolute(p)) throw new Error('Use the file’s full path.');
    const st = await stat(p).catch(() => undefined);
    if (!st) throw new Error(`There is no file at ${p}.`);
    if (!st.isFile()) throw new Error(`${p} is a folder. Zip it, and send the zip.`);
    if (!allowed(p, undefined, true)) throw new Error(`${path.basename(p)} is a secret, or a private file of git, Claude Code or Beluga: it never goes to a phone.`);
    if (st.size > MAX_SAVE_BYTES) throw new Error(`${path.basename(p)} is ${formatBytes(st.size)}, and a phone takes files up to ${formatBytes(MAX_SAVE_BYTES)}. It stays on ${THIS_COMPUTER}, at ${p}.`);
    const entry: Entry = { channel, path: p, size: st.size, ts: Date.now(), text: await isTextFile(p) };
    // Given again (a newer build): once, with the answer that gave it last.
    this.list = [...this.list.filter((e) => e.channel !== channel || e.path !== p), entry].slice(-MAX_KEPT);
    writeJson(this.file, this.list);
    return entry;
  }

  /** A conversation's outputs with the files it was given, newest first. */
  with(channel: string, outputs: readonly ConvOutput[]): readonly ConvOutput[] {
    const given = this.list.filter((e) => e.channel === channel);
    if (!given.length) return outputs;
    const paths = new Set(given.map((e) => e.path));
    return [...given.map((e): ConvOutput => ({ path: e.path, size: e.size, ts: e.ts, handed: e.text ? 'text' : 'file' })), ...outputs.filter((o) => !paths.has(o.path))].sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
  }
}

/** What the agent is told, so it tells you no more than is true. `phones`: paired here; `old`: a linked one's app can't save it yet. */
export function givenWords(e: Entry, phones: number, old: boolean): string {
  const name = path.basename(e.path);
  if (!phones) return `No phone is paired with ${THIS_COMPUTER}, so ${name} did not go to one. It was not copied either: tell your user that it is on ${THIS_COMPUTER}, at ${e.path}.`;
  return [
    `${name} (${formatBytes(e.size)}) is under your answer in this chat now, in Beluga on your user’s phone.`,
    'It is not on the phone yet: they tap it there, then Save. Tell them that.',
    `It needs no zip, no other name and no other way to send it. It was not copied: leave it at ${e.path} until they have it.`,
    ...(e.text ? ['It is text, so keys and tokens in it are blanked out on the phone.'] : []),
    ...(old ? ['The Beluga app on their phone is an older version, which may not save this type of file: tell them to update the app first (Settings there).'] : []),
  ].join(' ');
}
