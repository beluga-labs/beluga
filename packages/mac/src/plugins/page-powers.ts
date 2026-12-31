import { appDropScale } from '../chat/drop-model.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { inApp } from '../lib/boot.js';
import { copyText } from '../lib/copy.js';
import { cancelDictation, dictateInto, finishDictation, getDictation, subscribeDictation, wordsSoFar } from '../lib/dictation.js';
import { parseAccel } from '../lib/dictation-model.js';
import { saveBytesAs, saveTextAs } from '../lib/save-text.js';

/**
 * What a page of a plugin can do in a browser and couldn't in the app's window: save a file, copy,
 * take files dropped from outside, and hear you (page-script.ts has the page's side). Each needs your
 * own click or key in the page a moment before: a page never does one by itself.
 */

const MAX_NAME = 200;
/** As much as the Save panel takes (src-tauri/src/export.rs). */
const MAX_SAVE = 64 * 1024 * 1024;

/** You clicked or pressed something just now. A frame's click counts for the window around it. */
const yours = (what: string): void => {
  if (navigator.userActivation && !navigator.userActivation.isActive) throw new Error(`${what} needs a click or a key of the user first`);
};
const words = (v: unknown): string => (typeof v === 'string' ? v : '');

export async function savePage(name: unknown, contents: unknown, base64: unknown): Promise<boolean> {
  yours('save');
  const text = words(contents);
  if (text.length > MAX_SAVE) throw new Error('It is too big to save');
  const as = words(name).slice(0, MAX_NAME) || 'file.txt';
  return Boolean(await (base64 === true ? saveBytesAs(as, text) : saveTextAs(as, text)));
}

export async function copyPage(text: unknown): Promise<void> {
  yours('copy');
  await copyText(words(text));
}

type Say = (data: { readonly state: 'listening' | 'writing' | 'end'; readonly text: string; readonly error?: string }) => void;

/** Dictation for one page → start, stop and cancel, and the end of it when the page goes. */
export function pageDictation(say: Say): { readonly run: (what: unknown) => void; readonly close: () => void } {
  let off: (() => void) | undefined;
  const end = (text: string, error?: string): void => {
    off?.();
    off = undefined;
    say({ state: 'end', text, ...(error ? { error } : {}) });
  };
  const start = (): void => {
    yours('dictate');
    if (off) return;
    const mine = dictateInto((said) => {
      if (!off) return false;
      end(said);
      return true;
    });
    if (!mine) throw new Error('Beluga is listening already');
    let last = '';
    off = subscribeDictation(() => {
      const now = getDictation();
      // It asks for the language, then goes on. What it asks about at the end is asked on its pill.
      if (now.kind === 'language' || now.kind === 'getting') return;
      if (now.kind !== 'listening' && now.kind !== 'writing') return now.kind === 'off' && now.ended ? undefined : end('', now.kind === 'off' ? now.error : undefined);
      const text = wordsSoFar();
      const key = `${now.kind} ${text}`;
      if (key === last) return;
      last = key;
      say({ state: now.kind, text });
    });
  };
  return {
    run: (what) => {
      if (what === 'start') return start();
      if (!off) return;
      if (what === 'stop') void finishDictation();
      else if (what === 'cancel') cancelDictation();
    },
    close: () => {
      if (!off) return;
      off();
      off = undefined;
      cancelDictation();
    },
  };
}

/** Beluga's talk shortcut as the page compares keys with it. */
export function talkKeys(shortcut: string | null | undefined): { readonly code: string; readonly meta: boolean; readonly ctrl: boolean; readonly alt: boolean; readonly shift: boolean } | undefined {
  const a = shortcut ? parseAccel(shortcut) : undefined;
  return a && { code: a.code, meta: a.cmd, ctrl: a.ctrl, alt: a.alt, shift: a.shift };
}

/** Files dropped from Finder on this frame reach its page: the app takes such a drop itself, so the page never sees it. → stops. */
export function dropsInto(client: SocketClient, frame: () => HTMLIFrameElement | null, give: (data: { readonly x: number; readonly y: number; readonly files: readonly unknown[] }) => void, failed: (why: string) => void): () => void {
  if (!inApp()) return () => undefined;
  let stop: (() => void) | undefined;
  let gone = false;
  void import('../lib/file-drop.js').then(async ({ onFileDrop }) => {
    const un = await onFileDrop((e) => {
      if (e.type !== 'drop' || !e.paths.length) return;
      const el = frame();
      const scale = appDropScale();
      const x = e.position.x / scale;
      const y = e.position.y / scale;
      // Only what falls on the page itself, not on something over it.
      if (!el || document.elementFromPoint(x, y) !== el) return;
      const r = el.getBoundingClientRect();
      void Promise.all(e.paths.slice(0, 20).map((p) => client.api.plugins.dropped(p))).then(
        (files) => give({ x: x - r.left, y: y - r.top, files }),
        (err: unknown) => failed(err instanceof Error ? err.message : String(err)),
      );
    });
    if (gone) un();
    else stop = un;
  });
  return () => {
    gone = true;
    stop?.();
  };
}
