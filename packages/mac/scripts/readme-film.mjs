// The README's moving pictures, cut from Beluga's film.
//   node scripts/readme-film.mjs <beluga-film.mp4> [name…]   → assets/film/<name>.webp, and a <name>-still.webp of each
// Needs ffmpeg, and img2webp and cwebp (Homebrew: webp). The corners are see-through, so one file suits a light and a dark page.
import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const repo = path.resolve(import.meta.dirname, '../../..');
const out = path.join(repo, 'assets/film');
const tmp = path.join(repo, '.context/film-cut');
const [film, ...only] = process.argv.slice(2);

const WIDTH = 960;
const RADIUS = 20;

/**
 * Where each is in the film (s), and `still`: how far into it a moment reads on its own (s).
 * `crop`: the part of the 1920 by 1080 picture (its height, and its top). `idle`: played there and
 * back, so it never starts over.
 */
const CUTS = {
  header: { from: 127.1, to: 128.7, crop: [440, 420], idle: true, fps: 20, still: 0.8 },
  lanes: { from: 28.3, to: 44.1, fps: 15, still: 14.9 },
  friend: { from: 76.2, to: 86.7, fps: 15, still: 6.9 },
  whales: { from: 88.5, to: 103.6, fps: 15, still: 8.8 },
  lighthouse: { from: 68.8, to: 75.7, fps: 15, still: 5.4 },
  ask: { from: 50.4, to: 57.9, fps: 15, still: 3 },
};

async function cut(name, { from, to, crop: [high, top] = [1080, 0], idle, fps, still }) {
  const dir = path.join(tmp, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const h = Math.round((high * WIDTH) / 1920);
  // Rounded corners: see-through past the radius, soft for a pixel.
  const far = (at, size) => `max(0,max(${RADIUS}-${at}-0.5,${at}+0.5-(${size}-${RADIUS})))`;
  const round = `format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='255*clip(${RADIUS}+0.5-hypot(${far('X', WIDTH)},${far('Y', h)}),0,1)'`;
  await run('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(from), '-to', String(to), '-i', film, '-vf', `crop=1920:${high}:0:${top},fps=${fps},scale=${WIDTH}:${h}:flags=lanczos,${round}`, path.join(dir, '%04d.png')]);
  const frames = readdirSync(dir).sort().map((f) => path.join(dir, f));
  const played = idle ? [...frames, ...frames.slice(1, -1).reverse()] : frames;
  // The last frame of a story stays a while, before it starts again.
  const times = played.flatMap((f, i) => ['-d', String(!idle && i === played.length - 1 ? 1800 : Math.round(1000 / fps)), f]);
  const file = path.join(out, name);
  await run('img2webp', ['-loop', '0', '-lossy', '-q', '72', '-m', '4', ...times, '-o', `${file}.webp`], { maxBuffer: 1 << 26 });
  await run('cwebp', ['-quiet', '-q', '82', frames[Math.min(frames.length - 1, Math.round(still * fps))], '-o', `${file}-still.webp`]);
  console.log(`assets/film/${name}.webp: ${(statSync(`${file}.webp`).size / 1e6).toFixed(1)} MB`);
}

if (!film) throw new Error('Say where the film is: node scripts/readme-film.mjs <beluga-film.mp4> [name…]');
const unknown = only.filter((name) => !(name in CUTS));
if (unknown.length) throw new Error(`No such cut: ${unknown.join(', ')}. There are ${Object.keys(CUTS).join(', ')}.`);
mkdirSync(out, { recursive: true });
await Promise.all(Object.entries(CUTS).filter(([name]) => !only.length || only.includes(name)).map(([name, c]) => cut(name, c)));
