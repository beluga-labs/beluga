// Moving WebP pictures for the README. Needs img2webp and cwebp (Homebrew: webp).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const QUALITY = '80';

/**
 * Frames (PNG files, each with how long it stays in ms) as one picture that plays round and round.
 * Every frame is whole (`-kmax 1`). By default only what changed is kept, and where light changes slowly
 * the encoder takes it for unchanged: old squares stay on the picture.
 */
export const moving = (frames, to) => run('img2webp', ['-loop', '0', '-kmin', '0', '-kmax', '1', '-lossy', '-q', QUALITY, '-m', '4', ...frames.flatMap(({ file, ms }) => ['-d', String(ms), file]), '-o', to], { maxBuffer: 1 << 26 });

export const still = (from, to) => run('cwebp', ['-quiet', '-q', '84', from, '-o', to]);

/** The same without any loss, for a picture of the app: flat, so it stays small, and what is kept from the frame before is exactly the same. */
export const exact = (frames, to) => run('img2webp', ['-loop', '0', '-lossless', '-m', '4', ...frames.flatMap(({ file, ms }) => ['-d', String(ms), file]), '-o', to], { maxBuffer: 1 << 26 });
