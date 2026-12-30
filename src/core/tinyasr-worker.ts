import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';

/**
 * TinyASR on a thread of its own (tinyasr.ts starts it): speech in, words out, one recording at a time.
 * The recognizer is WebAssembly (native/tinyasr), so it is the same file on every computer. It writes down
 * one language, which it must be told: with 'auto', its language model (tinylid) hears which.
 */

/** A model file on disk: gzipped, as it came. */
export interface TinyAsrFile {
  readonly path: string;
  readonly sha256: string;
}

export interface TinyAsrWorkerData {
  /** native/tinyasr */
  readonly engine: string;
  readonly vad: TinyAsrFile;
  readonly lid: TinyAsrFile;
  /** Language → its recognizer. */
  readonly languages: Readonly<Record<string, TinyAsrFile>>;
}

export type TinyAsrAsk =
  /** Have what this language needs loaded. */
  | { readonly id: number; readonly do: 'load'; readonly language: string }
  /** A 16 kHz mono 16-bit WAV. `hint`: the language expected, for when 'auto' has little to go by. */
  | { readonly id: number; readonly do: 'write'; readonly wav: string; readonly language: string; readonly hint?: string };

export interface TinyAsrSaid {
  readonly text: string;
  /** The language it was written down in, or (`missed: 'language'`) the one it sounds like. */
  readonly language?: string;
  /** Someone spoke, and it isn't written down: in a language it doesn't know, or it found no words. */
  readonly missed?: 'language' | 'words';
}

export type TinyAsrAnswer = { readonly id: number } & ({ readonly said: TinyAsrSaid } | { readonly loaded: true } | { readonly error: string; /** This file isn't what it should be. */ readonly damaged?: string; /** It can't go on: the next words need a new thread. */ readonly fatal?: boolean });

const RATE = 16_000;
/**
 * With this much speech (seconds), a share below `least` for all its languages together means another one. On clips
 * of people reading, at 3 s that refuses 3 of 417 in its own languages, and 271 of 282 in Spanish, Portuguese,
 * German and French. With less speech than the last, nothing says for sure that it's another.
 */
const ANOTHER_LANGUAGE = [
  { after: 5, least: 0.15 },
  { after: 3, least: 0.1 },
  { after: 2, least: 0.025 },
] as const;
/** With less speech than this (seconds), the language is easy to mistake: the one expected is taken, unless another is this many times likelier. */
const SHORT_S = 2;
const FAR_LIKELIER = 3;
/** Fewer words than this for each second of speech: it lost some, so it's tried another way. */
const WORDS_A_SECOND = 0.8;
/** Less speech than this and no words is a noise, not something you said. */
const SAID_S = 0.4;
/** What the live way is fed at a time. */
const LIVE_PIECE = RATE / 10;

interface Engine {
  readonly memory: WebAssembly.Memory;
  tinyasr_alloc(n: number): number;
  tinyasr_dealloc(p: number, n: number): void;
  tinyasr_clock(): number;
  tinyasr_load(asr: number, asrLength: number, vad: number, vadLength: number, error: number, errorLength: number): number;
  tinyasr_file_new(models: number, language: number, beam: number, error: number, errorLength: number): number;
  tinyasr_file_push(file: number, pcm: number, n: number): void;
  tinyasr_file_finish(file: number): void;
  tinyasr_file_next(file: number): number;
  tinyasr_file_free(file: number): void;
  tinyasr_session_new(models: number, language: number, clock: number, beam: number, lowCpu: number, error: number, errorLength: number): number;
  tinyasr_session_push(session: number, pcm: number, n: number): number;
  tinyasr_session_finish(session: number): number;
  tinyasr_session_free(session: number): void;
  tinylid_load(model: number, n: number): number;
  tinylid_set_vad(model: number, vad: number, n: number): number;
  tinylid_num_languages(model: number): number;
  tinylid_language(model: number, i: number): number;
  tinylid_speech(model: number, pcm: number, n: number, out: number): bigint;
  tinylid_predict(model: number, pcm: number, n: number, rate: number, exact: number, out: number): number;
}

interface Word {
  readonly text: string;
  /** No space before it. */
  readonly join?: boolean;
}
type LiveEvent = { readonly type: string; readonly words?: readonly Word[] };

const ERROR_LENGTH = 512;
const data = workerData as TinyAsrWorkerData;

class Damaged extends Error {
  readonly file: string;

  constructor(file: string) {
    super('A file of the voice model is damaged');
    this.file = file;
  }
}

function modelFile(f: TinyAsrFile): Buffer {
  const packed = readFileSync(f.path);
  if (createHash('sha256').update(packed).digest('hex') !== f.sha256) throw new Damaged(f.path);
  return gunzipSync(packed);
}

class TinyAsr {
  private vad: Buffer | undefined;
  private lid: { readonly model: number; readonly codes: readonly string[] } | undefined;
  private readonly models = new Map<string, number>();
  private readonly x: Engine;
  private readonly error: number;

  constructor(x: Engine) {
    this.x = x;
    this.error = x.tinyasr_alloc(ERROR_LENGTH);
  }

  static start(dir: string): TinyAsr {
    const fast = path.join(dir, 'tinyasr-relaxed.wasm');
    const bytes = existsSync(fast) ? readFileSync(fast) : undefined;
    const wasm = bytes && WebAssembly.validate(bytes) ? bytes : readFileSync(path.join(dir, 'tinyasr.wasm'));
    const its = new WebAssembly.Instance(new WebAssembly.Module(wasm), { env: { now: () => performance.now() / 1000 } });
    return new TinyAsr(its.exports as unknown as Engine);
  }

  private bytes(b: Uint8Array): number {
    const p = this.x.tinyasr_alloc(b.length);
    new Uint8Array(this.x.memory.buffer).set(b, p);
    return p;
  }

  private withBytes<T>(b: Uint8Array, use: (p: number) => T): T {
    const p = this.bytes(b);
    try {
      return use(p);
    } finally {
      this.x.tinyasr_dealloc(p, b.length);
    }
  }

  private withSound<T>(pcm: Float32Array, use: (p: number) => T): T {
    const p = this.x.tinyasr_alloc(pcm.length * 4);
    new Float32Array(this.x.memory.buffer, p, pcm.length).set(pcm);
    try {
      return use(p);
    } finally {
      this.x.tinyasr_dealloc(p, pcm.length * 4);
    }
  }

  private text(p: number): string {
    const m = new Uint8Array(this.x.memory.buffer);
    return Buffer.from(m.subarray(p, m.indexOf(0, p))).toString('utf8');
  }

  private made(handle: number): number {
    if (!handle) throw new Error(this.text(this.error));
    return handle;
  }

  private vadFile(): Buffer {
    return (this.vad ??= modelFile(data.vad));
  }

  private listener(): { readonly model: number; readonly codes: readonly string[] } {
    if (this.lid) return this.lid;
    const file = modelFile(data.lid);
    const model = this.withBytes(file, (p) => this.x.tinylid_load(p, file.length));
    const vad = this.vadFile();
    if (!model || this.withBytes(vad, (p) => this.x.tinylid_set_vad(model, p, vad.length)) !== 0) throw new Error('The language model didn’t load');
    const codes = Array.from({ length: this.x.tinylid_num_languages(model) }, (_, i) => this.text(this.x.tinylid_language(model, i)));
    return (this.lid = { model, codes });
  }

  private recognizer(language: string): number {
    const had = this.models.get(language);
    if (had) return had;
    const its = data.languages[language];
    if (!its) throw new Error(`No recognizer for ${language}`);
    const file = modelFile(its);
    const vad = this.vadFile();
    const model = this.made(this.withBytes(file, (a) => this.withBytes(vad, (v) => this.x.tinyasr_load(a, file.length, v, vad.length, this.error, ERROR_LENGTH))));
    this.models.set(language, model);
    return model;
  }

  load(language: string): void {
    this.listener();
    if (language !== 'auto') this.recognizer(language);
  }

  /** Only the speech in it: music, noise and silence left out. */
  private speech(pcm: Float32Array): Float32Array {
    const { model } = this.listener();
    return this.withSound(pcm, (p) =>
      this.withSound(new Float32Array(pcm.length), (out) => {
        const n = Math.max(0, Number(this.x.tinylid_speech(model, p, pcm.length, out)));
        return new Float32Array(this.x.memory.buffer, out, n).slice();
      }),
    );
  }

  /** Which of its languages it hears; `other`: none of them, but this one. */
  private hear(speech: Float32Array, expected: string | undefined): { readonly ours: string; readonly other?: string } {
    const { model, codes } = this.listener();
    const shares = this.withSound(speech, (p) =>
      this.withSound(new Float32Array(codes.length), (out) => {
        if (this.x.tinylid_predict(model, p, speech.length, RATE, 0, out) !== 0) throw new Error('The language couldn’t be heard');
        return new Float32Array(this.x.memory.buffer, out, codes.length).slice();
      }),
    );
    const share = (code: string): number => shares[codes.indexOf(code)] ?? 0;
    const known = Object.keys(data.languages);
    const likeliest = known.reduce((a, b) => (share(b) > share(a) ? b : a));
    const short = expected !== undefined && speech.length / RATE < SHORT_S && share(likeliest) < share(expected) * FAR_LIKELIER;
    const ours = short ? expected : likeliest;
    const all = known.reduce((sum, code) => sum + share(code), 0);
    const least = ANOTHER_LANGUAGE.find((l) => speech.length / RATE >= l.after)?.least ?? 0;
    if (all >= least) return { ours };
    return { ours, other: codes[shares.indexOf(Math.max(...shares))]! };
  }

  /** All of it at once: as exact as live, for a tenth of the work. */
  private whole(model: number, language: string, pcm: Float32Array): string {
    const file = this.made(this.withBytes(Buffer.from(`${language}\0`), (l) => this.x.tinyasr_file_new(model, l, 0, this.error, ERROR_LENGTH)));
    try {
      this.withSound(pcm, (p) => this.x.tinyasr_file_push(file, p, pcm.length));
      this.x.tinyasr_file_finish(file);
      const words: Word[] = [];
      for (let piece = this.x.tinyasr_file_next(file); piece; piece = this.x.tinyasr_file_next(file)) words.push(...(JSON.parse(this.text(piece)) as Word[]));
      return joinWords(words);
    } finally {
      this.x.tinyasr_file_free(file);
    }
  }

  /** As if it were being said now: it sometimes hears what `whole` missed. */
  private live(model: number, language: string, pcm: Float32Array): string {
    const session = this.made(this.withBytes(Buffer.from(`${language}\0`), (l) => this.x.tinyasr_session_new(model, l, this.x.tinyasr_clock(), 0, 0, this.error, ERROR_LENGTH)));
    try {
      let words: Word[] = [];
      const take = (p: number): void => {
        if (!p) return;
        for (const e of JSON.parse(this.text(p)) as LiveEvent[]) {
          if (e.type === 'commit') words = [...words, ...(e.words ?? [])];
          else if (e.type === 'replace') words = [...(e.words ?? [])];
        }
      };
      for (let at = 0; at < pcm.length; at += LIVE_PIECE) {
        const piece = pcm.subarray(at, at + LIVE_PIECE);
        take(this.withSound(piece, (p) => this.x.tinyasr_session_push(session, p, piece.length)));
      }
      take(this.x.tinyasr_session_finish(session));
      return joinWords(words);
    } finally {
      this.x.tinyasr_session_free(session);
    }
  }

  write(pcm: Float32Array, language: string, hint: string | undefined): TinyAsrSaid {
    const speech = this.speech(pcm);
    let its = language;
    if (language === 'auto') {
      const expected = hint && data.languages[hint] ? hint : undefined;
      const heard = speech.length ? this.hear(speech, expected) : undefined;
      if (heard?.other) return { text: '', language: heard.other, missed: 'language' };
      its = heard?.ours ?? expected ?? Object.keys(data.languages)[0]!;
    }
    const model = this.recognizer(its);
    const seconds = speech.length / RATE;
    const enough = (text: string): boolean => countWords(text) >= Math.max(1, seconds * WORDS_A_SECOND);
    let text = this.whole(model, its, pcm);
    if (seconds >= SAID_S && !enough(text)) {
      const again = this.live(model, its, pcm);
      if (countWords(again) > countWords(text)) text = again;
    }
    if (!text && seconds >= SAID_S) return { text, language: its, missed: 'words' };
    return { text, ...(text ? { language: its } : {}) };
  }
}

const countWords = (text: string): number => text.split(/\s+/).filter(Boolean).length;

function joinWords(words: readonly Word[]): string {
  return words.map((w) => (w.join ? w.text : ` ${w.text}`)).join('').trim();
}

/** A WAV's samples: 16 kHz, one channel, 16 bits, which is what both microphones here record. */
function samplesOf(wav: Buffer): Float32Array {
  const no = new Error('That isn’t a recording Beluga can read');
  if (wav.length < 12 || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE') throw no;
  let right = false;
  for (let at = 12; at + 8 <= wav.length; ) {
    const name = wav.toString('latin1', at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    const from = at + 8;
    if (name === 'fmt ' && from + 16 <= wav.length) right = wav.readUInt16LE(from) === 1 && wav.readUInt16LE(from + 2) === 1 && wav.readUInt32LE(from + 4) === RATE && wav.readUInt16LE(from + 14) === 16;
    if (name === 'data') {
      if (!right) throw no;
      const n = Math.floor(Math.min(size, wav.length - from) / 2);
      return Float32Array.from({ length: n }, (_, i) => wav.readInt16LE(from + i * 2) / 32_768);
    }
    at = from + size + (size % 2);
  }
  throw no;
}

let engine: TinyAsr | undefined;

function answer(m: TinyAsrAsk): TinyAsrAnswer {
  engine ??= TinyAsr.start(data.engine);
  if (m.do === 'load') {
    engine.load(m.language);
    return { id: m.id, loaded: true };
  }
  return { id: m.id, said: engine.write(samplesOf(readFileSync(m.wav)), m.language, m.hint) };
}

parentPort!.on('message', (m: TinyAsrAsk) => {
  try {
    parentPort!.postMessage(answer(m));
  } catch (e) {
    // A trap leaves the engine's memory in the middle of something.
    const fatal = e instanceof WebAssembly.RuntimeError;
    parentPort!.postMessage({ id: m.id, error: e instanceof Error ? e.message : String(e), ...(e instanceof Damaged ? { damaged: e.file } : {}), ...(fatal ? { fatal } : {}) } satisfies TinyAsrAnswer);
  }
});
