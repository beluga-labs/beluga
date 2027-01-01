// The README's recordings of the app at work, in dark and light.
//   node scripts/readme-clips.mjs [name…]   → assets/app/<name>-<dark|light>.webp, and a -still.webp of each
// Needs img2webp and cwebp (Homebrew: webp). Every take has an app of its own (own-app.mjs). It is taken at
// 2x and kept without loss, so the words are as sharp as in the app.
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { app } from './own-app.mjs';
import { exact, still } from './webp.mjs';

const repo = path.resolve(import.meta.dirname, '../../..');
const out = path.join(repo, 'assets/app');
const tmp = path.join(repo, '.context/clips');
const only = process.argv.slice(2);

/** The whole window, or only the chat: then its words are as large as in the app. */
const WINDOW = { width: 1000, height: 620 };
const CHAT = { width: 860, height: 560 };
/** GitHub's own page colours: the window's corners are cut out on them. */
const THEMES = { dark: '#0d1117', light: '#ffffff' };
/** The shortest a frame stays (ms). */
const FRAME_MS = 50;
const AT_ONCE = 3;

const side = (page) => page.getByRole('navigation', { name: 'Sidebar' });
const main = (page) => page.locator('main');
const box = (page) => page.locator('textarea:not(.xterm-helper-textarea)');
const beat = (page, ms) => page.waitForTimeout(ms);
const idle = (page) => page.getByRole('button', { name: 'Stop Claude' }).waitFor({ state: 'detached', timeout: 60_000 });

/** The pointer goes there the way a hand does, then clicks. */
async function click(page, target, { press = true } = {}) {
  await target.waitFor();
  const to = await target.boundingBox();
  const from = page.pointer ?? { x: page.viewportSize().width * 0.6, y: page.viewportSize().height * 0.62 };
  const at = { x: to.x + Math.min(to.width / 2, 120), y: to.y + to.height / 2 };
  for (let i = 1; i <= 22; i++) {
    const k = (i / 22) ** 2 * (3 - 2 * (i / 22));
    await page.mouse.move(from.x + (at.x - from.x) * k, from.y + (at.y - from.y) * k);
    await beat(page, 16);
  }
  page.pointer = at;
  await beat(page, 180);
  if (press) await page.mouse.click(at.x, at.y);
}

async function type(page, text) {
  await page.keyboard.type(text, { delay: 42 });
  await beat(page, 450);
}

async function open(page, name) {
  const row = side(page).getByRole('button', { name, exact: true }).first();
  if (!(await row.isVisible())) await side(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await beat(page, 700);
}

async function hideSidebar(page) {
  await page.getByRole('button', { name: 'Hide sidebar' }).click();
  await beat(page, 500);
}

async function say(page, text) {
  await box(page).fill(text);
  await page.keyboard.press('Enter');
  await beat(page, 1500);
  await idle(page);
}

/** Up to a part of the answer, once the chat has settled at its end. */
async function look(page, target) {
  await beat(page, 900);
  await page.mouse.move(page.viewportSize().width / 2, page.viewportSize().height / 2);
  page.pointer = { x: page.viewportSize().width / 2, y: page.viewportSize().height / 2 };
  await page.mouse.wheel(0, -60);
  await beat(page, 120);
  await target.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  await beat(page, 1500);
}

async function hidePanel(page) {
  await page.getByRole('button', { name: 'Hide the panel' }).click();
  await beat(page, 400);
}

/** What each shows: `ready` sets it up, `run` is what is recorded; `still`: how far into it (0 to 1) a moment reads on its own. `answerFirst`: it opens on how it ends, for one that starts with an empty chat. */
const CLIPS = {
  /** You say it, it gets a worktree, it asks when it needs you, and another task is ready to merge. */
  tasks: {
    still: 0.62,
    async ready(page) {
      // Another task, done before this one starts.
      await open(page, 'add-auth');
      await say(page, 'Add auth to the payment routes and write tests');
      await side(page).getByRole('button', { name: 'bob-api', exact: true }).first().click();
      await hidePanel(page);
    },
    async run(page) {
      await click(page, box(page).first());
      await type(page, 'Add sign-in to the payments API');
      await page.keyboard.press('Enter');
      const cookies = main(page).getByText('Signed cookies').first();
      await cookies.waitFor();
      await beat(page, 1900);
      await click(page, cookies);
      await main(page).getByText('to it next').waitFor();
      await beat(page, 1800);
      await click(page, side(page).getByRole('button', { name: 'add-auth', exact: true }));
      await beat(page, 900);
      await click(page, page.getByRole('button', { name: /^Merge/ }).first(), { press: false });
      await beat(page, 1500);
    },
  },
  /** @bob: your agent asks his, he approves, the result comes back as a table. */
  friend: {
    size: CHAT,
    answerFirst: true,
    still: 0.6,
    async ready(page) {
      await side(page).getByRole('button', { name: 'Turn On' }).click();
      await side(page).getByRole('button', { name: /^bob, / }).waitFor({ timeout: 30_000 });
      await open(page, 'webhook-retries');
      await hidePanel(page);
      await hideSidebar(page);
      // The notices of who came online are gone by then.
      await beat(page, 6000);
    },
    async run(page) {
      await click(page, box(page));
      await type(page, '@bob run the tests in bob-api');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Enter');
      await main(page).getByText('27 tests').waitFor({ timeout: 40_000 });
      await idle(page);
      await beat(page, 2600);
    },
  },
  /** Whales that ask, and two answers. */
  whales: {
    still: 0,
    async ready(page) {
      await side(page).getByRole('button', { name: /^Pod/ }).first().click();
      await page.getByRole('tab', { name: 'Whales' }).click();
      await beat(page, 2500);
    },
    async run(page) {
      await beat(page, 1500);
      await click(page, main(page).getByRole('button', { name: 'Merge', exact: true }).first());
      await beat(page, 2400);
      await click(page, main(page).getByRole('button', { name: 'Yes, Watch Deploys' }).first());
      await beat(page, 2400);
    },
  },
  /** Where it runs: pick another computer, and a chat that is at work on one. */
  computers: {
    still: 0.4,
    async ready(page) {
      await open(page, 'add-auth');
      await say(page, 'Add auth to the payment routes and write tests');
      await hidePanel(page);
    },
    async run(page) {
      await click(page, main(page).getByText('This Mac').first());
      await beat(page, 1500);
      await click(page, page.getByText('build-box', { exact: true }).last());
      await beat(page, 2200);
      await click(page, side(page).getByRole('button', { name: /^webhook-retries/ }).nth(1));
      await box(page).waitFor();
      await beat(page, 1200);
      await click(page, box(page));
      await type(page, 'Run the tests');
      await page.keyboard.press('Enter');
      await beat(page, 5500);
    },
  },
  /** A question about the data: stats and a chart you can use. */
  ask: {
    // High enough for the whole chart.
    size: { ...CHAT, height: 760 },
    answerFirst: true,
    still: 0.95,
    async ready(page) {
      await open(page, 'webhook-retries');
      await hidePanel(page);
      await hideSidebar(page);
    },
    async run(page) {
      await click(page, box(page));
      await type(page, 'show me the payments dashboard');
      await page.keyboard.press('Enter');
      const chart = page.getByRole('figure', { name: 'Chart: Payments per day' }).last();
      await chart.waitFor({ timeout: 40_000 });
      await idle(page);
      await look(page, page.getByRole('figure', { name: 'Stats: Payments this week' }).last());
      await click(page, chart.getByRole('button', { name: 'Wallet' }));
      await beat(page, 1000);
      await click(page, chart.getByRole('button', { name: 'Wallet' }));
      await beat(page, 700);
      const looks = chart.getByRole('radiogroup', { name: 'Show as' }).getByRole('radio');
      // Table, line, area, bars.
      await click(page, looks.nth(3));
      await beat(page, 1500);
    },
  },
};

/** Over the page: the pointer you see, and the window's rounded corners. */
function dress([paper, line]) {
  const add = (css, html = '') => {
    const el = document.createElement('div');
    el.style.cssText = `position:fixed;pointer-events:none;z-index:2147483647;${css}`;
    el.innerHTML = html;
    document.body.append(el);
    return el;
  };
  add(`inset:0;border-radius:14px;box-shadow:0 0 0 40px ${paper},inset 0 0 0 1px ${line}`);
  const hand = add('left:0;top:0;opacity:0;transition:opacity .2s', '<svg width="24" height="28" viewBox="0 0 24 28"><path d="M3 2v19.5l5.2-4.8 3.2 7.4 3.2-1.4-3.2-7.2h7.2z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>');
  addEventListener('mousemove', (e) => {
    hand.style.opacity = '1';
    hand.style.transform = `translate(${e.clientX - 3}px,${e.clientY - 2}px)`;
  }, true);
  addEventListener('mousedown', () => hand.firstElementChild.animate([{ transform: 'scale(1)' }, { transform: 'scale(.78)' }, { transform: 'scale(1)' }], 240), true);
  addEventListener('keydown', () => (hand.style.opacity = '0'), true);
}

/** Every picture the window draws from here on, with when it was drawn. */
async function camera(page, dir) {
  const cdp = await page.context().newCDPSession(page);
  const shots = [];
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const last = shots.at(-1);
    if (!last || metadata.timestamp - last.at >= FRAME_MS / 1000) shots.push({ at: metadata.timestamp, data });
    // The newest one is always what the window looks like now.
    else shots[shots.length - 1] = { at: last.at, data };
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined);
  });
  await cdp.send('Page.startScreencast', { format: 'png', maxWidth: 4000, maxHeight: 4000 });
  const from = Date.now() / 1000;
  return async () => {
    await cdp.send('Page.stopScreencast');
    const end = Date.now() / 1000;
    return shots.map(({ at, data }, i) => {
      const file = path.join(dir, `${String(i).padStart(5, '0')}.png`);
      writeFileSync(file, Buffer.from(data, 'base64'));
      const next = shots[i + 1]?.at ?? end;
      return { file, at: at - from, ms: Math.max(FRAME_MS, Math.round((next - at) * 1000)) };
    });
  };
}

async function take(browser, name, theme) {
  const dir = path.join(tmp, `${name}-${theme}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const { url, stop } = await app();
  const context = await browser.newContext({ viewport: CLIPS[name].size ?? WINDOW, deviceScaleFactor: 2, colorScheme: theme });
  try {
    await context.addInitScript(() => localStorage.setItem('beluga.onboarding.v1', JSON.stringify({ version: 'readme', at: 0, how: 'finished' })));
    const page = await context.newPage();
    await page.goto(url);
    await side(page).waitFor();
    // A whale that comes by, and notices about other chats, wait until later.
    await page.addStyleTag({ content: "[data-testid='sentinel-visit'], [class*='_toasts_'], [class*='_banner_'] { display: none !important; }" });
    await beat(page, 1200);
    const clip = CLIPS[name];
    await clip.ready(page);
    await page.evaluate(dress, [THEMES[theme], theme === 'dark' ? 'rgb(255 255 255 / 0.16)' : 'rgb(0 0 0 / 0.16)']);
    const cut = await camera(page, dir);
    await clip.run(page);
    const taken = await cut();
    const frames = clip.answerFirst ? [{ ...taken.at(-1), ms: 2200 }, ...taken] : taken;
    const file = path.join(out, `${name}-${theme}`);
    const long = frames.reduce((sum, f) => sum + f.ms, 0);
    let gone = 0;
    const best = frames.find((f) => (gone += f.ms) >= long * clip.still) ?? frames.at(-1);
    await still(best.file, `${file}-still.webp`);
    await exact(frames, `${file}.webp`);
    console.log(`assets/app/${name}-${theme}.webp: ${frames.length} frames, ${(long / 1000).toFixed(1)} s, ${(statSync(`${file}.webp`).size / 1e6).toFixed(1)} MB`);
  } finally {
    await context.close();
    await stop();
  }
}

const unknown = only.filter((name) => !(name in CLIPS));
if (unknown.length) throw new Error(`No such clip: ${unknown.join(', ')}. There are ${Object.keys(CLIPS).join(', ')}.`);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const jobs = (only.length ? only : Object.keys(CLIPS)).flatMap((name) => Object.keys(THEMES).map((theme) => [name, theme]));
const failed = [];
const worker = async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) await take(browser, ...job).catch((err) => failed.push(`${job.join(' ')}: ${err.message.slice(0, 400)}`));
};
await Promise.all(Array.from({ length: AT_ONCE }, worker));
await browser.close();
if (failed.length) throw new Error(`Not taken:\n${failed.join('\n')}`);
