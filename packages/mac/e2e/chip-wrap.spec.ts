import { expect, test, type Page } from './fixtures.js';
import { openGroupChat } from './helpers.js';

/**
 * A chip in the message box is one solid block: where it doesn't fit in the rest of a line, all of
 * it goes to the next one, and the words after it stay where the box's own words are. Its words
 * break nowhere (a "-", a "/", a URL). One wider than the whole box is cut with an ellipsis; one
 * whose words must stay as typed ("@add-auth") shows those words on both lines, never a sliver.
 */

// Sharp pictures, when it takes them (SHOTS).
test.use({ deviceScaleFactor: process.env.SHOTS ? 2 : 1 });

const composer = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)').last();
const layer = (page: Page) => page.getByTestId('mention-highlighter');

const OWNER = 'pK3-x_Q9aZ01bC2dE3fG4hI5jK6lM7nO';
const chat = (title: string, n: number): string => `@${title} (chat: ${OWNER}/ws:wt-00000000000${n})`;
const CHAT_LIST = ['Read this thread: https://chat.example', 'Read this thread: https://chat.example/a-b', 'on the demo app, propose 4-5 alternatives'].map(chat);
const CHATS = CHAT_LIST.join(' ');

/** `words` in the box, each chat ("@Title (chat: ref)") and worktree link written short, as a drop or a paste does. */
async function put(page: Page, words: string): Promise<void> {
  const boxed = await page.evaluate(async (words) => {
    const w = window as unknown as { __wrap?: Promise<{ store: { getState(): { projects: [] } } }> };
    w.__wrap ??= import('/src/lib/boot.ts').then((m) => m.connect(m.capabilities(() => ({ ok: true, message: '' }))));
    const chats = await import('/src/chat/chat-box.ts');
    const worktrees = await import('/src/chat/worktree-box.ts');
    const names = worktrees.worktreeNamesOf((await w.__wrap).store.getState().projects);
    const named = [...names].find(([, name]) => name.includes('-'))!;
    return chats.boxChats(worktrees.toBox(words.replaceAll('worktree:it', `worktree:${named[0]}`), names));
  }, words);
  await composer(page).fill(boxed);
}

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await openGroupChat(page);
  await expect(composer(page)).toBeVisible();
}

/** Each chip in the box: the lines its words are on, and what shows of it (its face, or its words on each line). */
const chips = (page: Page) =>
  layer(page).evaluate((el) =>
    [...el.querySelectorAll<HTMLElement>('mark')].map((mark) => {
      const [room, face] = [mark.firstElementChild!, mark.lastElementChild!];
      const f = face.getBoundingClientRect();
      const lines = [...room.getClientRects()].filter((r) => r.width > 0);
      return {
        kind: mark.dataset.kind!,
        lines: lines.length,
        face: { width: f.width, tall: f.height > lines[0]!.height * 1.5, inside: f.right <= el.getBoundingClientRect().right + 1 },
        widest: Math.max(...lines.map((r) => r.width)),
        wordsShow: getComputedStyle(room).visibility === 'visible',
      };
    }),
  );

/** A picture of the box with `words` in it, for a pull request (SHOTS=folder). */
async function shot(page: Page, words: string, name: string): Promise<void> {
  if (!process.env.SHOTS) return;
  await put(page, words);
  const at = (await composer(page).boundingBox())!;
  await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, clip: { x: at.x - 12, y: at.y - 70, width: at.width + 24, height: at.height + 120 } });
}

/** Clicking where the layer draws `words` puts the box's caret there: both wrap at the same places. */
async function expectAligned(page: Page, words: string): Promise<void> {
  const at = await layer(page).evaluate((el, words) => {
    const span = [...el.querySelectorAll('span')].find((s) => !s.closest('mark') && s.textContent!.includes(words))!;
    const range = document.createRange();
    const from = span.textContent!.indexOf(words);
    range.setStart(span.firstChild!, from);
    range.setEnd(span.firstChild!, from + 1);
    const r = range.getBoundingClientRect();
    return { x: r.left + 1, y: r.top + r.height / 2 };
  }, words);
  await page.mouse.click(at.x, at.y);
  await expect.poll(() => composer(page).evaluate((el: HTMLTextAreaElement, words) => el.selectionStart - el.value.indexOf(words), words)).toBe(0);
}

test('chat and worktree chips at the end of a line go to the next one whole, and the words after follow', async ({ page }) => {
  await open(page);
  for (const words of [CHATS, 'in worktree:it and worktree:it then worktree:it']) {
    // Many places the line's end can fall in the last chip.
    for (let pad = 1; pad <= 81; pad += 8) {
      await put(page, `${'e'.repeat(pad)} ${words} -> Put together these`);
      await expect(layer(page).locator('mark')).toHaveCount(3);
      for (const c of await chips(page)) {
        expect(c, `${words} after ${pad} letters`).toMatchObject({ lines: 1, face: { tall: false, inside: true } });
        expect(c.face.width).toBeGreaterThan(60);
      }
      if (pad % 40 === 1) await expectAligned(page, 'together');
    }
  }
  await shot(page, `${CHAT_LIST[0]!} ${chat('Read this thread: example.com/ab', 1)} ${CHAT_LIST[2]!} -> Put together these three chats`, 'chats');
});

test('chips whose words must break, and one wider than the box, still show their name', async ({ page }) => {
  await open(page);
  // Typed names stay as typed: where one breaks, its words show on both lines instead of a chip over them.
  const typed = '@add-auth @bob-api @claude:mia @add-auth @bob-api @claude:mia @add-auth';
  let broke = 0;
  const pictured = (pad: number): Promise<void> => shot(page, `${'e'.repeat(pad)} ${typed} ${typed} ${typed} together`, 'typed');
  for (let pad = 1; pad <= 85; pad += 6) {
    await put(page, `${'e'.repeat(pad)} ${typed} ${typed} ${typed} together`);
    for (const c of await chips(page)) {
      expect(c, `after ${pad} letters`).toMatchObject({ wordsShow: c.lines > 1 });
      if (c.lines > 1 && !broke++) await pictured(pad);
    }
  }
  expect(broke).toBeGreaterThan(0);

  // The box gets narrower than a title (its words don't change): one line of chip, inside the box.
  await put(page, `see ${CHATS} together`);
  await layer(page).evaluate((el) => (el.parentElement!.style.width = '180px'));
  await expect.poll(async () => (await chips(page)).every((c) => c.lines > 1 && !c.face.tall && c.face.inside && Math.abs(c.face.width - c.widest) < 1)).toBe(true);
  await shot(page, `see ${CHATS} together`, 'narrow');
  // Wide again, each is on its own line whole.
  await layer(page).evaluate((el) => (el.parentElement!.style.width = ''));
  await expect.poll(async () => (await chips(page)).every((c) => c.lines === 1 && c.face.width > 100)).toBe(true);

  // Narrow from the start, the words after one still follow it.
  await layer(page).evaluate((el) => (el.parentElement!.style.width = '180px'));
  await put(page, `see ${CHAT_LIST[2]!} together now`);
  await expectAligned(page, 'together');
  await layer(page).evaluate((el) => (el.parentElement!.style.width = ''));

  // A whole mention (a draft from before, a task's box) over two lines: a readable chip on one of them.
  for (let pad = 1; pad <= 85; pad += 14) {
    await composer(page).fill(`${'e'.repeat(pad)} ${CHATS} together`);
    for (const c of await chips(page)) {
      expect(c, `after ${pad} letters`).toMatchObject({ face: { tall: false, inside: true } });
      expect(c.face.width).toBeGreaterThan(100);
    }
  }
});
