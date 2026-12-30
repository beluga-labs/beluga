// The README's header (src/showcase/art), frame by frame. The app at work is readme-clips.mjs.
//   node scripts/readme-pictures.mjs [name…]   → assets/pictures/<name>.webp, and a <name>-still.webp of each
// Needs img2webp and cwebp. Starts its own vite. The corners are see-through, so one file suits a light and a dark page.
import { mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { moving, still } from './webp.mjs';

const mac = path.resolve(import.meta.dirname, '..');
const repo = path.resolve(mac, '../..');
const out = path.join(repo, 'assets/pictures');
const tmp = path.join(repo, '.context/pictures');
const only = process.argv.slice(2);
/** Whole hundredths of a second would be a GIF's; a WebP counts in ms. */
const FPS = 25;

async function take(browser, base, name) {
  const page = await browser.newPage({ viewport: { width: 880, height: 440 }, deviceScaleFactor: 2 });
  await page.goto(`${base}pictures.html?name=${name}&hold`);
  await page.waitForFunction(() => window.pictures);
  const { high, takes, still: best } = await page.evaluate((n) => window.pictures.all[n], name);
  const dir = path.join(tmp, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const at = async (t, file) => {
    await page.evaluate((x) => window.pictures.show(x), t);
    await page.screenshot({ path: file, omitBackground: true, clip: { x: 0, y: 0, width: 880, height: high } });
    return file;
  };
  const frames = [];
  for (let i = 0; i < takes * FPS; i++) frames.push({ file: await at(i / (takes * FPS), path.join(dir, `${String(i).padStart(4, '0')}.png`)), ms: 1000 / FPS });
  const file = path.join(out, name);
  await still(await at(best, path.join(dir, 'still.png')), `${file}-still.webp`);
  await moving(frames, `${file}.webp`);
  await page.close();
  console.log(`assets/pictures/${name}.webp: ${(statSync(`${file}.webp`).size / 1e6).toFixed(1)} MB`);
}

mkdirSync(out, { recursive: true });
const server = await createServer({ root: mac, configFile: path.join(mac, 'vite.config.ts'), server: { port: 0, strictPort: false }, logLevel: 'error' });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(`${base}pictures.html?hold`);
  await page.waitForFunction(() => window.pictures);
  const all = await page.evaluate(() => Object.keys(window.pictures.all));
  const unknown = only.filter((name) => !all.includes(name));
  if (unknown.length) throw new Error(`No such picture: ${unknown.join(', ')}. There are ${all.join(', ')}.`);
  await Promise.all((only.length ? only : all).map((name) => take(browser, base, name)));
} finally {
  await browser.close();
  await server.close();
}
