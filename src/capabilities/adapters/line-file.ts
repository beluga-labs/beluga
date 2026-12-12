import { createReadStream } from 'node:fs';
import type { Readable } from 'node:stream';
import * as zlib from 'node:zlib';

/** A line longer than this is left out (a conversation's pictures sit in one line): what's asked of a file fits far below it. */
const LINE_MAX = 32 * 1024 * 1024;

/** Codex compresses a conversation's file a week after its last line. This Node may be too old to read those. */
export const readsZstd = typeof zlib.createZstdDecompress === 'function';

/**
 * A file's whole lines from byte `from` on (of its contents, for a compressed one), a chunk's worth
 * at a time, each with where the next line starts. A last line still being written is left for later.
 */
export async function* linesFrom(file: string, from: number): AsyncGenerator<{ readonly lines: readonly string[]; readonly next: number }> {
  const compressed = file.endsWith('.zst');
  const raw = createReadStream(file, { ...(compressed ? {} : { start: from }), highWaterMark: 1 << 20 });
  const stream: Readable = compressed ? raw.pipe(zlib.createZstdDecompress()) : raw;
  // A failed read ends the pipe's other side too.
  if (compressed) raw.on('error', (err) => stream.destroy(err));
  let skip = compressed ? from : 0;
  let next = from;
  let rest: Buffer[] = [];
  let held = 0;
  let tooLong = false;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      const data = skip ? chunk.subarray(Math.min(skip, chunk.length)) : chunk;
      skip -= chunk.length - data.length;
      const last = data.lastIndexOf(0x0a);
      if (last < 0) {
        held += data.length;
        tooLong ||= held > LINE_MAX;
        if (tooLong) rest = [];
        else rest.push(data);
        continue;
      }
      const head = data.subarray(0, last + 1);
      const lines = Buffer.concat([...rest, head]).toString('utf8').split('\n').slice(0, -1);
      next += held + head.length;
      yield { lines: tooLong ? lines.slice(1) : lines, next };
      const tail = data.subarray(last + 1);
      rest = tail.length ? [tail] : [];
      held = tail.length;
      tooLong = false;
    }
  } finally {
    raw.destroy();
    stream.destroy();
  }
}
