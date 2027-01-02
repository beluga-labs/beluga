import { execFile } from '../core/proc.js';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { mkdtemp, open, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { isArtifact, outputKind } from '../core/claude-code/outputs.js';
import { isAttachmentName, isOwnImageFile, roomAttachmentsDir } from '../core/attachments.js';
import { isSecretPath, namesSecret } from '../core/shares.js';
import { redactSecrets } from '../shared/steps.js';
import { soundMime } from '../shared/typed-cells.js';
import { COMPANION_PIECE, type OutputView } from './protocol.js';
import { THE_COMPUTER, YOUR_COMPUTER } from '../shared/assistant.js';

/**
 * Files on the phone travel only as refs: a view hands out `out:<random>` for a path on the Mac,
 * the phone asks for `get {ref, variant, off}`, and the Mac resolves it here, checking again
 * before a byte is read that it's an output (`isArtifact`: pictures anywhere, text outside the
 * project or where outputs go; never source code) and not a secret (`isSecretPath`, by the path
 * given and where it really leads). The phone never learns a path. A file your agent gave you
 * (handed.ts) needs no known type: text goes redacted, anything else as it is, and never a secret.
 *
 * Variants: `thumb` (a picture's longest side 640 px, or a video's first frame (Quick Look), JPEG, made with `sips` (elsewhere than a Mac: by Beluga itself, pictures only) and cached under
 * ~/.beluga/companion/thumbs), `full` (the bytes), `text` (a text output, secrets redacted). Each
 * answer is one piece of at most COMPANION_PIECE bytes from `off`; the phone asks for the next.
 *
 * A kept table's document or storage object (BLG-386) is a ref too (`docRef`): it names the cell,
 * never a path, and its bytes come from Sentinel when it's fetched (a storage object fetched then
 * through a link signed on the Mac, held in memory a moment for its pieces). Text goes redacted.
 */

/** Refs kept (the oldest go first: views hand them out again when they're still shown). */
const MAX_REFS = 5_000;

/**
 * What a document ref names: a typed cell of a kept table (a sentinel's metric, its column and the
 * cell's value), a run's file (BLG-392: its report, a step's output, a document), or a metric's whole
 * history as CSV, made when it's fetched; or a file in a whale's own folder.
 */
export type DocKey =
  | { readonly sentinelId: string; readonly metric: string; readonly column: string; readonly value: string; readonly run?: undefined; readonly history?: undefined; readonly file?: undefined }
  | { readonly run: string; readonly name: string; readonly sentinelId?: undefined; readonly history?: undefined; readonly file?: undefined }
  | { readonly history: string; readonly sentinelId: string; readonly run?: undefined; readonly file?: undefined }
  | { readonly file: string; readonly sentinelId: string; readonly run?: undefined; readonly history?: undefined };

const docKeyOf = (doc: DocKey): string => (doc.run !== undefined ? `run\u0000${doc.run}\u0000${doc.name}` : doc.file !== undefined ? `file\u0000${doc.sentinelId}\u0000${doc.file}` : doc.history !== undefined ? `history\u0000${doc.sentinelId}\u0000${doc.history}` : `doc\u0000${doc.sentinelId}\u0000${doc.metric}\u0000${doc.column}\u0000${doc.value}`);

/** `copy`: a picture's copy in Beluga's own folder of them (roomAttachmentsDir), the one place there the phone may read. `handed`: your agent gave you this file (handed.ts). */
type RefEntry = { readonly path: string; readonly cwd?: string; readonly copy?: boolean; readonly handed?: boolean; readonly doc?: undefined } | { readonly doc: DocKey; readonly path?: undefined; readonly cwd?: undefined };

/** A document's bytes, from Sentinel (Sentinels.documentBytes). */
export type DocumentBytes = (doc: DocKey) => Promise<{ readonly name: string; readonly mime: string; readonly bytes: Uint8Array }>;

const docText = (mime: string): boolean => mime.startsWith('text/') || mime === 'application/json' || mime === 'image/svg+xml';

const MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson',
  '.ndjson': 'application/x-ndjson',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.xml': 'application/xml',
};
export const mimeOf = (p: string): string => MIME[path.extname(p).toLowerCase()] ?? soundMime(p) ?? (outputKind(p) === 'text' ? 'text/plain' : 'application/octet-stream');

/** Where a path really is (links resolved), or the path itself when it's gone. */
const realOf = (p: string): string => {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
};

/** Git's own files and Claude Code's (its login, every transcript, not a worktree it made): not even when your agent gives you one. */
const PRIVATE = /(^|[\\/])(\.git|\.claude(?![\\/]worktrees[\\/]))[\\/]|[\\/]\.claude\.json$/i;

/** May the phone see this file at all: an output (or, `handed`, a file your agent gave you), and no secret by its path or where it leads. */
export function allowed(p: string, cwd?: string, handed = false): boolean {
  const may = (x: string, from?: string): boolean => (handed ? path.isAbsolute(x) && !PRIVATE.test(x) : isArtifact(x, from));
  if (!may(p, cwd)) return false;
  const real = realOf(p);
  if (isSecretPath(p, real)) return false;
  return real === p || (!isSecretPath(real, real) && may(real, cwd ? realOf(cwd) : undefined));
}

/** Files looked through by isTextFile, by path, size and time (the oldest go first). */
const textFiles = new Map<string, Promise<boolean>>();

/** Is this file text (UTF-8 to its end, no NUL)? A program or an archive says no within its first bytes. */
export async function isTextFile(p: string): Promise<boolean> {
  const st = await stat(p);
  const key = `${p}\0${st.size}\0${st.mtimeMs}`;
  let known = textFiles.get(key);
  if (!known) {
    known = (async () => {
      const utf8 = new TextDecoder('utf-8', { fatal: true });
      try {
        for await (const part of createReadStream(p) as AsyncIterable<Buffer>) {
          if (part.includes(0)) return false;
          utf8.decode(part, { stream: true });
        }
        utf8.decode();
        return true;
      } catch (err) {
        if (err instanceof TypeError) return false;
        textFiles.delete(key);
        throw err;
      }
    })();
    textFiles.set(key, known);
    if (textFiles.size > 200) textFiles.delete(textFiles.keys().next().value!);
  }
  return known;
}

/** Text cut where a line ends (else a character), so a piece splits no letter, and no secret on one line. */
export function wholeLines(buf: Buffer): Buffer {
  const nl = buf.lastIndexOf(10);
  if (nl > 0) return buf.subarray(0, nl + 1);
  let cut = buf.length;
  while (cut > 0 && (buf[cut - 1]! & 0xc0) === 0x80) cut--;
  if (cut > 0 && buf[cut - 1]! >= 0xc0) cut--;
  return buf.subarray(0, cut || buf.length);
}

/** One piece of a text, secrets redacted. `next` says where the following one starts: redacting changes the length. */
function textPiece(raw: Buffer, off: number, size: number, mime: string): Piece {
  for (let max = raw.length; ; max = Math.floor(max / 2)) {
    const part = off + max >= size ? raw.subarray(0, max) : wholeLines(raw.subarray(0, max));
    const text = Buffer.from(redactSecrets(part.toString('utf8')), 'utf8');
    if (text.length > COMPANION_PIECE && max > 4096) continue;
    const next = off + part.length;
    return { off, b64: text.toString('base64').slice(0, Math.ceil(COMPANION_PIECE / 3) * 4), eof: next >= size, size, mime, next };
  }
}

/** Paths handed out as refs: the same path keeps its ref, so a view that didn't change hashes the same. */
export class RefTable {
  private readonly byRef = new Map<string, RefEntry>();
  private readonly byPath = new Map<string, string>();

  constructor(private readonly random: () => string = () => randomBytes(12).toString('base64url')) {}

  /** The ref for a path, or undefined when it may not go to the phone (checked only by name here; again when it's fetched). */
  refFor(p: string, cwd?: string, handed = false): string | undefined {
    if (handed ? PRIVATE.test(p) || !path.isAbsolute(p) : !isArtifact(p, cwd)) return undefined;
    if (namesSecret(p)) return undefined;
    const known = this.byPath.get(p);
    if (known) {
      const entry = this.byRef.get(known);
      if (handed && entry?.path && !entry.handed) this.byRef.set(known, { ...entry, handed: true });
      return known;
    }
    const ref = `out:${this.random()}`;
    this.byRef.set(ref, { path: p, ...(cwd ? { cwd } : {}), ...(handed ? { handed: true } : {}) });
    this.byPath.set(p, ref);
    this.trim();
    return ref;
  }

  /**
   * The copy of a picture Claude showed in an answer others read too (core/answer-images.ts): its link
   * names only this file. By its name alone here; where it really is, when it's fetched.
   */
  copy(file: string): OutputView | undefined {
    if (!isAttachmentName(file)) return undefined;
    const p = path.join(roomAttachmentsDir(), file);
    let ref = this.byPath.get(p);
    if (!ref) {
      ref = `out:${this.random()}`;
      this.byRef.set(ref, { path: p, copy: true });
      this.byPath.set(p, ref);
      this.trim();
    }
    return { ref, name: file.replace(/^answer-[0-9a-f]{12}-/, '').slice(0, 256), kind: outputKind(file) };
  }

  /** The ref for a kept table's typed cell, a run's file or a metric's history: the same one keeps its ref. */
  docRef(doc: DocKey): string {
    const key = docKeyOf(doc);
    const known = this.byPath.get(key);
    if (known) return known;
    const ref = `out:${this.random()}`;
    this.byRef.set(ref, { doc });
    this.byPath.set(key, ref);
    this.trim();
    return ref;
  }

  private trim(): void {
    if (this.byRef.size <= MAX_REFS) return;
    const [oldest] = this.byRef.entries().next().value as [string, RefEntry];
    this.byRef.delete(oldest);
    for (const [k, v] of this.byPath) if (v === oldest) this.byPath.delete(k);
  }

  /** An output as a view shows it, or undefined when it may not go to the phone. */
  output(p: string, extra: { size?: number; ts?: number; by?: string; cwd?: string; handed?: 'file' | 'text' } = {}): OutputView | undefined {
    const ref = this.refFor(p, extra.cwd, extra.handed !== undefined);
    if (!ref) return undefined;
    const kind = outputKind(p);
    return {
      ref,
      name: path.basename(p).slice(0, 256),
      kind: kind === 'file' && extra.handed ? extra.handed : kind,
      ...(extra.handed ? { handed: true } : {}),
      ...(extra.size !== undefined ? { size: Math.max(0, Math.round(extra.size)) } : {}),
      ...(extra.ts !== undefined ? { ts: Math.max(0, Math.round(extra.ts)) } : {}),
      ...(extra.by ? { by: extra.by.slice(0, 200) } : {}),
    };
  }

  resolve(ref: string): RefEntry | undefined {
    return this.byRef.get(ref);
  }
}

export type Variant = 'thumb' | 'full' | 'text';

export interface Piece {
  readonly off: number;
  readonly b64: string;
  readonly eof: boolean;
  /** The whole thing's size (the thumbnail's, for a thumb). */
  readonly size: number;
  readonly mime: string;
  /** Where a text's next piece starts in the file. */
  readonly next?: number;
}

/** Makes a thumbnail of `src` at `dest` (JPEG, longest side 640 px). */
export type Thumbnailer = (src: string, dest: string) => Promise<void>;

/** macOS's own image tool: no dependency, handles every picture format the Mac does. */
export const sipsThumbnailer: Thumbnailer = (src, dest) =>
  new Promise((resolve, reject) => {
    execFile('sips', ['-Z', '640', '-s', 'format', 'jpeg', src, '--out', dest], { windowsHide: true, timeout: 20_000 }, (err) => (err ? reject(new Error('Could not make a thumbnail')) : resolve()));
  });

/** Windows and Linux have no sips: the picture is read and made small here (PNG, JPEG, GIF, SVG). */
export const jsThumbnailer: Thumbnailer = async (src, dest) => {
  const { shrinkImageFile } = await import('../image/shrink.js');
  await shrinkImageFile(src, dest, 640, 'jpeg').catch(() => {
    throw new Error('Could not make a thumbnail');
  });
};

/** Quick Look is the Mac's: elsewhere a video has no poster (the phone shows its kind instead). */
export const noPoster: Thumbnailer = () => Promise.reject(new Error('No poster for videos on this computer'));

/** The thumbnailers for this system: the Mac's own tools there, Beluga's own (pictures only) elsewhere. */
export const thumbnailersFor = (platform: NodeJS.Platform = process.platform): { readonly thumbnail: Thumbnailer; readonly poster: Thumbnailer } =>
  platform === 'darwin' ? { thumbnail: sipsThumbnailer, poster: quickLookPoster } : { thumbnail: jsThumbnailer, poster: noPoster };

/**
 * A video's poster frame, the way Finder makes it (Quick Look), then a JPEG like a picture's. Only
 * the formats Quick Look draws (MP4, M4V, MOV): it can hang on others, so it's never asked, and
 * it's stopped after a while.
 */
export const quickLookPoster: Thumbnailer = async (src, dest) => {
  if (!/\.(mp4|m4v|mov)$/i.test(src)) throw new Error('No poster for this kind of video');
  const dir = await mkdtemp(path.join(path.dirname(dest), 'ql-'));
  try {
    await new Promise<void>((resolve, reject) => {
      execFile('qlmanage', ['-t', '-s', '640', '-o', dir, src], { windowsHide: true, timeout: 15_000 }, (err) => (err ? reject(new Error('Could not make a poster')) : resolve()));
    });
    const made = (await readdir(dir)).find((n) => n.endsWith('.png'));
    if (!made) throw new Error('Could not make a poster');
    await sipsThumbnailer(path.join(dir, made), dest);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

export interface FileServerOptions {
  readonly refs: RefTable;
  /** ~/.beluga/companion/thumbs */
  readonly thumbsDir: string;
  readonly thumbnail?: Thumbnailer;
  /** A video's poster frame (quickLookPoster). */
  readonly poster?: Thumbnailer;
  /** A kept table's documents (Sentinel's); none: their refs don't open. */
  readonly documents?: DocumentBytes;
}

async function readPiece(file: string, off: number, max: number): Promise<{ bytes: Buffer; size: number }> {
  const handle = await open(file, 'r');
  try {
    const st = await handle.stat();
    if (!st.isFile()) throw new Error('Not a file');
    const len = Math.max(0, Math.min(max, st.size - off));
    const bytes = Buffer.alloc(len);
    if (len) await handle.read(bytes, 0, len, off);
    return { bytes, size: st.size };
  } finally {
    await handle.close();
  }
}

/** Answers the phone's `get`: one piece of an output, checked again first. */
export class FileServer {
  private readonly making = new Map<string, Promise<string>>();

  constructor(private readonly opts: FileServerOptions) {}

  async piece(ref: string, variant: Variant, off: number): Promise<Piece> {
    const entry = this.opts.refs.resolve(ref);
    if (!entry) throw new Error('That file is no longer offered; pull to refresh');
    if (entry.doc) return this.docPiece(entry.doc, variant, off);
    // A copy that isn't there reads as gone; anything else in that folder is refused.
    if (entry.copy ? existsSync(entry.path) && !isOwnImageFile(entry.path, roomAttachmentsDir()) : !allowed(entry.path, entry.cwd, entry.handed)) throw new Error("That file can't be opened on the phone");
    if (!existsSync(entry.path)) throw new Error(`That file is no longer on ${YOUR_COMPUTER}`);
    const named = outputKind(entry.path);
    // A file you were given whose name doesn't say what it holds: looked at again, it may have changed.
    const kind = named === 'file' && entry.handed && (await isTextFile(entry.path)) ? 'text' : named;
    if (variant === 'thumb') {
      if ((kind !== 'image' && kind !== 'video') || soundMime(entry.path)) throw new Error('Only pictures and videos have thumbnails');
      const here = thumbnailersFor();
      const thumb = await this.thumb(entry.path, kind === 'video' ? (this.opts.poster ?? here.poster) : (this.opts.thumbnail ?? here.thumbnail));
      const { bytes, size } = await readPiece(thumb, off, COMPANION_PIECE);
      return { off, b64: bytes.toString('base64'), eof: off + bytes.length >= size, size, mime: 'image/jpeg' };
    }
    if (variant === 'text') {
      if (kind !== 'text' && kind !== 'json' && kind !== 'markdown') throw new Error('That file is not text');
      const { bytes, size } = await readPiece(entry.path, off, COMPANION_PIECE);
      // Secrets a log printed stay on the Mac (the same redaction as steps and outputs on the Mac).
      return textPiece(bytes, off, size, mimeOf(entry.path));
    }
    // A text output only ever leaves redacted (`text`): never its raw bytes, which a save would keep (BLG-123).
    if (kind === 'text' || kind === 'json' || kind === 'markdown') throw new Error('Text files come redacted: ask for its text');
    const { bytes, size } = await readPiece(entry.path, off, COMPANION_PIECE);
    return { off, b64: bytes.toString('base64'), eof: off + bytes.length >= size, size, mime: mimeOf(entry.path) };
  }

  /** One piece of a kept table's document: text redacted, as any text output; a picture is its own thumbnail. */
  private async docPiece(doc: DocKey, variant: Variant, off: number): Promise<Piece> {
    if (!this.opts.documents) throw new Error(`Documents open on ${THE_COMPUTER}`);
    const { mime, bytes } = await this.opts.documents(doc);
    if (variant === 'text') {
      if (!docText(mime)) throw new Error('That file is not text');
      return textPiece(Buffer.from(bytes.subarray(off, off + COMPANION_PIECE)), off, bytes.byteLength, mime);
    }
    if (docText(mime)) throw new Error('Text files come redacted: ask for its text');
    if (variant === 'thumb' && !mime.startsWith('image/')) throw new Error('Only pictures have thumbnails here');
    const part = Buffer.from(bytes.subarray(off, off + COMPANION_PIECE));
    return { off, b64: part.toString('base64'), eof: off + part.length >= bytes.byteLength, size: bytes.byteLength, mime };
  }

  /** The cached thumbnail of a picture (made once per version of the file). */
  private async thumb(src: string, make: Thumbnailer): Promise<string> {
    const st = await stat(src);
    const key = createHash('sha256').update(`${src}\0${st.size}\0${st.mtimeMs}`).digest('hex').slice(0, 32);
    const dest = path.join(this.opts.thumbsDir, `${key}.jpg`);
    try {
      if ((await stat(dest)).size > 0) return dest;
    } catch {
      // not made yet
    }
    let pending = this.making.get(dest);
    if (!pending) {
      mkdirSync(this.opts.thumbsDir, { recursive: true, mode: 0o700 });
      pending = make(src, dest).then(() => dest);
      this.making.set(dest, pending);
      void pending.finally(() => this.making.delete(dest)).catch(() => undefined);
    }
    return pending;
  }
}
