// The README's pictures: the onboarding's scenes over its sea (src/showcase), one frame at a time.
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
/** The page is this much taller than the picture: the sea lies lower and leaves the scene its air (showcase.css). */
const DROP = 44;
/** GitHub's own page colours: the corners of each picture are cut out on them. */
const THEMES = { dark: '#0d1117', light: '#ffffff' };

/**
 * Each picture's size (CSS px, drawn at 1x) and which stretch of it to keep: `from` skips the first round
 * and `ms` is one round. `still`: how far into it (0 to 1) the still is, a moment that reads on its own.
 */
const SCENES = {
  // The fall, the splash, the name, the pod. It plays from the start.
  hello: { w: 880, h: 520, ms: 7600, still: 0.85, drop: 0 },
  task: { w: 880, h: 620, from: 15_400, ms: 15_400, still: 0.68 },
  parallel: { w: 880, h: 520, from: 13_500, ms: 13_500, still: 0.3 },
  scratch: { w: 880, h: 590, from: 8200, ms: 8200, still: 0.8 },
  tables: { w: 880, h: 640, ms: 14_400, still: 0.55 },
  look: { w: 880, h: 600, ms: 10_800, still: 0.5 },
  friends: { w: 880, h: 580, from: 11_400, ms: 11_400, still: 0.93 },
  // One friend invited to Work here.
  together: { w: 880, h: 540, from: 19_400, ms: 9700, still: 0.88 },
  // One whale of five and its job.
  pod: { w: 880, h: 580, from: 12_800, ms: 12_800, still: 0.6 },
  machines: { w: 880, h: 600, from: 10_300, ms: 10_300, still: 0.6 },
  earnings: { w: 880, h: 500, from: 5400, ms: 5400, still: 0.75 },
  // Afloat in the wormhole. A still only (no `ms`): every pixel of it moves, and a GIF of it is past 10 MB.
  ready: { w: 880, h: 500, from: 5000, drop: 0 },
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
  const context = await browser.newContext({ viewport: { width: scene.w, height: scene.h + (scene.drop ?? DROP) }, deviceScaleFactor: 1, colorScheme: theme });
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
  const count = scene.ms ? Math.round(((scene.ms + BLEND_MS) / 1000) * FPS) : 1;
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
  if (scene.ms) await blendSeam(dir, count);
  const file = path.join(out, `${name}-${theme}`);
  if (scene.ms) await gifOf(browser, dir, `${file}.gif`, THEMES[theme]);
  // The still, in its own 256 colours. Narrow screens get it (GitHub's phone app flickers the whole README while GIFs play).
  const kept = readdirSync(dir).filter((f) => /^\d+\.png$/.test(f)).length;
  const frame = path.join(dir, `${String(Math.round((kept - 1) * (scene.still ?? 0))).padStart(5, '0')}.png`);
  await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', frame, '-lavfi', 'split[a][b];[a]palettegen=max_colors=256:stats_mode=single[p];[b][p]paletteuse=dither=none', '-frames:v', '1', `${file}-still.png`]);
  console.log(`${path.relative(repo, file)}: ${scene.ms ? `${(statSync(`${file}.gif`).size / 1e6).toFixed(1)} MB` : 'a still'}`);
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
