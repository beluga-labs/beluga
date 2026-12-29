import { expect, test, type Page } from './fixtures.js';

/**
 * A chip in the message box is one solid block: where it doesn't fit in the rest of a line, all of
 * it goes to the next one, and the words after it stay where the box's own words are. Its words
 * break nowhere (a "-", a "/", a URL). One wider than the whole box is cut with an ellipsis; one
 * whose words must stay as typed ("@add-auth") shows those words on both lines, never a sliver.
 */

const composer = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)').last();
const layer = (page: Page) => page.getByTestId('mention-highlighter');

const OWNER = 'pK3-x_Q9aZ01bC2dE3fG4hI5jK6lM7nO';
const chat = (title: string, n: number): string => `@${title} (chat: ${OWNER}/ws:wt-00000000000${n})`;
const CHATS = ['Read this thread: https://chat.example', 'Read this thread: https://chat.example/a-b', 'on the demo app, propose 4-5 alternatives'].map(chat).join(' ');

/** The box of "Your Mac", holding `words` with each chat (as "@Title (chat: ref)") and worktree link written short, as a drop or a paste does. */
async function put(page: Page, words: string): Promise<void> {
  const boxed = await page.evaluate(async (words) => {
    const chats = await import('/src/chat/chat-box.ts');
    const worktrees = await import('/src/chat/worktree-box.ts');
    return chats.boxChats(worktrees.toBox(words, new Map([['wt-1a2b3c4d5e6f', 'fix-the/header-on-4-5-pages']])));
  }, words);
  await composer(page).fill(boxed);
}

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Sidebar' }).getByText('Your Mac', { exact: true }).click();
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
  for (const words of [CHATS, 'in worktree:wt-1a2b3c4d5e6f and worktree:wt-1a2b3c4d5e6f then worktree:wt-1a2b3c4d5e6f']) {
    // Every place the line's end can fall in the last chip.
    for (let pad = 1; pad <= 85; pad += 4) {
      await put(page, `${'e'.repeat(pad)} ${words} -> Put together these`);
      await expect(layer(page).locator('mark')).toHaveCount(3);
      for (const c of await chips(page)) {
        expect(c, `${words} after ${pad} letters`).toMatchObject({ lines: 1, face: { tall: false, inside: true } });
        expect(c.face.width).toBeGreaterThan(100);
      }
      if (pad % 20 === 1) await expectAligned(page, 'together');
    }
  }
  if (process.env.SHOTS) {
    await put(page, `${CHATS} -> Put together these three chats`);
    await page.locator('[data-mode]').filter({ has: composer(page) }).last().screenshot({ path: `${process.env.SHOTS}/chips.png` });
  }
});

test('chips whose words must break, and one wider than the box, still show their name', async ({ page }) => {
  await open(page);
  // Typed names stay as typed: where one breaks, its words show on both lines instead of a chip over them.
  const typed = '@add-auth @bob-api @claude:mia @add-auth @bob-api @claude:mia @add-auth';
  let broke = 0;
  for (let pad = 1; pad <= 85; pad += 2) {
    await put(page, `${'e'.repeat(pad)} ${typed} ${typed} ${typed} together`);
    for (const c of await chips(page)) {
      expect(c, `after ${pad} letters`).toMatchObject({ wordsShow: c.lines > 1 });
      if (c.lines > 1) broke++;
    }
  }
  expect(broke).toBeGreaterThan(0);

  // The box gets narrower than a title (its words don't change): one line of chip, inside the box.
  await put(page, `see ${CHATS} together`);
  await layer(page).evaluate((el) => (el.parentElement!.style.width = '180px'));
  await expect.poll(async () => (await chips(page)).every((c) => c.lines > 1 && !c.face.tall && c.face.inside && Math.abs(c.face.width - c.widest) < 1)).toBe(true);
  await expectAligned(page, 'together');
  // Wide again, each is on its own line whole.
  await layer(page).evaluate((el) => (el.parentElement!.style.width = ''));
  await expect.poll(async () => (await chips(page)).every((c) => c.lines === 1 && c.face.width > 100)).toBe(true);

  // A whole mention (a draft from before, a task's box) over two lines: a readable chip on one of them.
  for (let pad = 1; pad <= 85; pad += 7) {
    await composer(page).fill(`${'e'.repeat(pad)} ${CHATS} together`);
    for (const c of await chips(page)) {
      expect(c, `after ${pad} letters`).toMatchObject({ face: { tall: false, inside: true } });
      expect(c.face.width).toBeGreaterThan(100);
    }
  }
});
