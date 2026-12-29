// The README's Make it yours, from the onboarding (src/showcase), one frame at a time. The film's cuts are readme-film.mjs.
//   node scripts/readme-scenes.mjs [scene…]   → assets/scenes/<scene>-<dark|light>.gif, and a -still.png of each
// Needs ffmpeg. Starts its own vite; no daemon. Time is stepped by hand (Playwright's clock for
// timers and frames, and every CSS and Web animation moved to match), so each frame is exact at any
// speed. Each GIF is cut where its story starts over, and its end blends into its start.
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const mac = path.resolve(import.meta.dirname, '..');
const repo = path.resolve(mac, '../..');
const out = path.join(repo, 'assets/scenes');
const tmp = path.join(repo, '.context/scenes');
const only = process.argv.slice(2);

const run = promisify(execFile);

// Drawn at 1x: smooth beats sharp. 20 a second is a whole number of a GIF's hundredths.
const FPS = 20;
const TICK = 10;
/** How long the end blends into the start. */
const BLEND_MS = 600;
/** So many are recorded at a time. */
const AT_ONCE = 6;
/** GitHub's own page colours: the pictures lie on them. */
const THEMES = { dark: '#0d1117', light: '#ffffff' };

/**
 * Each picture's size (CSS px, drawn at 1x) and which stretch of it to keep: `from` skips the first round
 * and `ms` is one round. `drop`: the page is this much taller than the picture, so the sea lies lower (showcase.css). `still`: how far into it (0 to 1) the still is, a moment that reads on its own.
 */
const SCENES = {
  look: { w: 880, h: 600, ms: 10_800, still: 0.5, drop: 44 },
};

/** Moves every CSS and Web animation on by `dt` (a new one starts at 0), and finishes what has run its course. */
function stepAnimations(dt) {
  for (const a of document.getAnimations()) {
    if (a.playState === 'finished' || a.playState === 'idle') continue;
    if (!a.__held) {
      a.__held = true;
      a.pause();
      a.currentTime = 0;
      continue;
    }
    const end = a.effect?.getComputedTiming().endTime ?? 0;
    const next = Number(a.currentTime ?? 0) + dt;
    if (Number.isFinite(end) && next >= end) {
      a.play();
      a.finish();
    } else a.currentTime = next;
  }
}

async function frames(browser, base, name, scene, theme, dir) {
  const dt = 1000 / FPS;
  const context = await browser.newContext({ viewport: { width: scene.w, height: scene.h + (scene.drop ?? 0) }, deviceScaleFactor: 1, colorScheme: theme });
  const page = await context.newPage();
  // Time stands still between frames: only the steps below move it.
  const start = new Date('2026-11-02T09:00:00Z').getTime();
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start + 1000);
  const bg = encodeURIComponent(THEMES[theme]);
  await page.goto(`${base}showcase.html?scene=${name}&theme=${theme}&bg=${bg}&w=${scene.w}&h=${scene.h}`);
  await page.evaluate(() => document.fonts.ready);
  // A frame in small ticks: React commits between them, so a scene's next timer starts close to on time.
  const step = async () => {
    for (let t = 0; t < dt; t += TICK) await page.clock.runFor(Math.min(TICK, dt - t));
    await page.evaluate(stepAnimations, dt);
  };
  for (let t = 0; t < (scene.from ?? 0); t += dt) await step();
  const count = Math.round(((scene.ms + BLEND_MS) / 1000) * FPS);
  for (let i = 0; i < count; i++) {
    await step();
    writeFileSync(path.join(dir, `${String(i).padStart(5, '0')}.png`), await page.screenshot({ clip: { x: 0, y: 0, width: scene.w, height: scene.h } }));
  }
  await context.close();
  return count;
}

/** The last frames, past the loop, blended over the first ones: the end flows into the start. */
async function blendSeam(dir, count) {
  const tail = Math.round((BLEND_MS / 1000) * FPS);
  const keep = count - tail;
  for (let i = 0; i < tail; i++) {
    const head = path.join(dir, `${String(i).padStart(5, '0')}.png`);
    const after = path.join(dir, `${String(keep + i).padStart(5, '0')}.png`);
    // Frame i of the loop: mostly what comes after the end at first, the start itself by the last.
    const opacity = (1 - (i + 1) / (tail + 1)).toFixed(3);
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', after, '-i', head, '-filter_complex', `[0][1]blend=all_mode=normal:all_opacity=${opacity}`, '-update', '1', `${head}.tmp.png`]);
    renameSync(`${head}.tmp.png`, head);
  }
  for (let i = keep; i < count; i++) rmSync(path.join(dir, `${String(i).padStart(5, '0')}.png`));
}

/** The palette ffmpeg picks, with its nearest colour moved onto the page's exactly (so the edges never show). */
async function exactPalette(browser, file, hex) {
  const page = await browser.newPage();
  const png = readFileSync(file).toString('base64');
  const fixed = await page.evaluate(
    async ({ png, hex }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height);
      const want = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      let best = 0;
      let dist = Infinity;
      for (let p = 0; p < d.data.length; p += 4) {
        const e = (d.data[p] - want[0]) ** 2 + (d.data[p + 1] - want[1]) ** 2 + (d.data[p + 2] - want[2]) ** 2;
        if (e < dist) [dist, best] = [e, p];
      }
      d.data.set([...want, 255], best);
      g.putImageData(d, 0, 0);
      return c.toDataURL('image/png').split(',')[1];
    },
    { png, hex },
  );
  writeFileSync(file, Buffer.from(fixed, 'base64'));
  await page.close();
}

async function gifOf(browser, dir, gif, page) {
  const input = ['-framerate', String(FPS), '-i', path.join(dir, '%05d.png')];
  const palette = path.join(dir, 'palette.png');
  await run('ffmpeg', ['-y', '-loglevel', 'error', ...input, '-vf', 'format=rgb24,palettegen=max_colors=256:stats_mode=full', palette]);
  await exactPalette(browser, palette, page);
  await run('ffmpeg', ['-y', '-loglevel', 'error', ...input, '-i', palette, '-lavfi', '[0]format=rgb24[v];[v][1]paletteuse=dither=none:diff_mode=rectangle', '-loop', '0', gif]);
}

async function record(browser, base, name, scene, theme) {
  const dir = path.join(tmp, `${name}-${theme}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const count = await frames(browser, base, name, scene, theme, dir);
  await blendSeam(dir, count);
  const file = path.join(out, `${name}-${theme}`);
  await gifOf(browser, dir, `${file}.gif`, THEMES[theme]);
  // The still, in its own 256 colours. Narrow screens get it (GitHub's phone app flickers the whole README while GIFs play).
  const kept = readdirSync(dir).filter((f) => /^\d+\.png$/.test(f)).length;
  const frame = path.join(dir, `${String(Math.round((kept - 1) * scene.still)).padStart(5, '0')}.png`);
  await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', frame, '-lavfi', 'split[a][b];[a]palettegen=max_colors=256:stats_mode=single[p];[b][p]paletteuse=dither=none', '-frames:v', '1', `${file}-still.png`]);
  console.log(`${path.relative(repo, file)}: ${(statSync(`${file}.gif`).size / 1e6).toFixed(1)} MB`);
}

mkdirSync(out, { recursive: true });
const unknown = only.filter((name) => !(name in SCENES));
if (unknown.length) throw new Error(`No such scene: ${unknown.join(', ')}. There are ${Object.keys(SCENES).join(', ')}.`);
const server = await createServer({ root: mac, configFile: path.join(mac, 'vite.config.ts'), server: { port: 0, strictPort: false }, logLevel: 'error' });
await server.listen();
const base = server.resolvedUrls.local[0];
// Chromium's compositor draws a clip-path that waits for its delay unclipped: the typed words flashed.
const browser = await chromium.launch({ args: ['--disable-blink-features=CompositeClipPathAnimation'] });
const jobs = Object.entries(SCENES).flatMap(([name, scene]) => (only.length && !only.includes(name) ? [] : Object.keys(THEMES).map((theme) => () => record(browser, base, name, scene, theme))));
const worker = async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) await job();
};
try {
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
} finally {
  await browser.close();
  await server.close();
}
