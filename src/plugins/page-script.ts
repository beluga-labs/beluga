/**
 * `beluga.js`: what every page of a plugin has as `window.beluga` (docs/plugins.md, "The page API").
 * Put into each page before its own scripts. It only talks to the Beluga window that frames it, by
 * postMessage: packages/mac/src/plugins/bridge.ts answers. Plain JavaScript, served as it is.
 */
export const PAGE_SCRIPT = `(() => {
  'use strict';
  // Not a way around the addresses the manifest names.
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel']) {
    try {
      delete window[name];
    } catch {}
  }
  const waiting = new Map();
  const listeners = new Map();
  let next = 1;
  let context = {};
  let isReady;
  const ready = new Promise((resolve) => (isReady = resolve));
  const post = (message) => window.parent.postMessage({ beluga: 1, ...message }, '*');
  const call = (method, ...args) =>
    new Promise((resolve, reject) => {
      const id = next++;
      waiting.set(id, { resolve, reject });
      post({ id, method, args });
    });
  // One can come before the page listens (it opened for it): it waits for the first who does.
  let held;
  const emit = (event, data) => {
    if (event === 'command' && !(listeners.get(event) || { size: 0 }).size) return void (held = { data });
    for (const fn of [...(listeners.get(event) || [])]) {
      try {
        fn(data);
      } catch (err) {
        report(err);
      }
    }
  };
  const report = (err) => post({ method: 'log', args: ['error', String((err && (err.stack || err.message)) || err).slice(0, 4000)] });
  const paint = (theme) => {
    if (!theme) return;
    const root = document.documentElement;
    root.dataset.theme = theme.dark ? 'dark' : 'light';
    root.style.colorScheme = theme.dark ? 'dark' : 'light';
    for (const [name, value] of Object.entries(theme.tokens || {})) root.style.setProperty(name, value);
  };
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (e.source !== window.parent || !m || m.beluga !== 1) return;
    if (m.event === 'hello' || m.event === 'context') {
      context = m.data;
      paint(context.theme);
      const corner = context.corner || { width: 0, height: 0 };
      document.documentElement.style.setProperty('--corner-w', corner.width + 'px');
      document.documentElement.style.setProperty('--corner-h', corner.height + 'px');
      if (m.event === 'hello') isReady(context);
      else emit('context', context);
      return;
    }
    if (m.event === 'files') return dropped(m.data);
    if (m.event === 'dictation') return heard(m.data);
    if (m.event === 'chat') return (chatEvents.get(m.data.key) || (() => {}))(m.data.event, m.data.data);
    if (m.event) return emit(m.event, m.data);
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.ok) w.resolve(m.result);
    else w.reject(new Error(m.error));
  });
  // Beluga's shortcuts (the command menu, Settings…) while the keyboard is here: those the page doesn't use itself.
  window.addEventListener('keydown', (e) => {
    // Beluga's own talk shortcut, in a field of the page; Esc and Return while it listens there.
    const t = context.talk;
    if (e.isTrusted && t && !e.repeat && e.code === t.code && e.metaKey === t.meta && e.ctrlKey === t.ctrl && e.altKey === t.alt && e.shiftKey === t.shift) {
      e.preventDefault();
      if (speaking) speaking.stop();
      else if (field()) dictate();
      return;
    }
    if (speaking && speaking.plain && (e.key === 'Escape' || e.key === 'Enter')) {
      e.preventDefault();
      e.stopPropagation();
      return e.key === 'Escape' ? speaking.cancel() : speaking.stop();
    }
    if (!e.isTrusted || e.defaultPrevented || !(e.metaKey || e.ctrlKey)) return;
    const { key, code, metaKey, ctrlKey, altKey, shiftKey } = e;
    post({ method: 'key', args: [{ key, code, metaKey, ctrlKey, altKey, shiftKey }] });
  });
  window.addEventListener('error', (e) => report(e.error || e.message));
  window.addEventListener('unhandledrejection', (e) => report(e.reason));
  /* What a page does in a browser, done by the app: its window has no downloads, no drops from outside and no microphone for a frame. */
  const bytes = async (blob) => {
    const url = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    return url.slice(url.indexOf(',') + 1);
  };
  const save = async (name, content) => (content instanceof Blob ? call('save', name, await bytes(content), true) : call('save', name, String(content), false));
  const copy = (text) => call('copy', String(text));
  try {
    Object.defineProperty(navigator.clipboard, 'writeText', { value: copy, configurable: true });
  } catch {}
  // <a download>: where it goes is asked in the app's Save panel. Read at once: a page lets go of its blob right after the click.
  const downloads = (a) => {
    if (!a.hasAttribute('download') || !/^(blob:|data:)/.test(a.href) && new URL(a.href, location.href).origin !== location.origin) return false;
    const name = a.download || decodeURIComponent(a.href.split(/[?#]/)[0].split('/').pop() || '') || 'file';
    fetch(a.href).then((r) => r.blob()).then((blob) => save(name, blob)).catch(report);
    return true;
  };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!downloads(this)) click.call(this);
  };
  document.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[download]') : null;
    if (a && !e.defaultPrevented && downloads(a)) e.preventDefault();
  });
  // Files dropped from outside the app, as the drop a browser makes of them.
  const dropped = ({ x, y, files }) => {
    const data = new DataTransfer();
    for (const f of files) data.items.add(new File([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
    const at = document.elementFromPoint(x, y) || document.body;
    for (const type of ['dragenter', 'dragover', 'drop']) at.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer: data }));
  };
  // Beluga's own dictation: it listens, shows itself and writes down what you say; the page gets the words.
  let speaking;
  const field = () => {
    const el = document.activeElement;
    return el && !el.readOnly && !el.disabled && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && /^(text|search|url|email|tel)$/.test(el.type))) ? el : undefined;
  };
  const heard = ({ text, state, error }) => {
    const s = speaking;
    if (!s) return;
    if (state === 'end') speaking = undefined;
    try {
      if (state === 'end') s.onEnd(text, error);
      else s.onText(text, state);
    } catch (err) {
      report(err);
    }
  };
  const dictate = (o = {}) => {
    if (speaking) return speaking;
    const into = field();
    const put = (text) => {
      if (!text || !into || !into.isConnected) return;
      into.focus();
      const before = 'value' in into ? into.value.slice(0, into.selectionStart ?? into.value.length) : '';
      const said = (before && !/\\s$/.test(before) ? ' ' : '') + text;
      if (!document.execCommand('insertText', false, said) && 'setRangeText' in into) {
        into.setRangeText(said, into.selectionStart, into.selectionEnd, 'end');
        into.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };
    speaking = Object.freeze({
      plain: !o.onEnd,
      onText: o.onText || (() => {}),
      onEnd: o.onEnd || put,
      stop: () => call('dictate', 'stop').catch(report),
      cancel: () => call('dictate', 'cancel').catch(report),
    });
    call('dictate', 'start').catch((err) => heard({ state: 'end', text: '', error: err.message }));
    return speaking;
  };
  // Beluga's own chat over an element of the page: this says where the element is, and whether the page has something over it.
  let spots = 0;
  const chatEvents = new Map();
  const chat = (element, spec) => {
    const key = 'chat' + ++spots;
    const heard = new Map();
    let at = element;
    let now = { ...spec };
    let sent;
    let gone = false;
    let frame;
    const covered = (r) => {
      for (const [x, y] of [[0.5, 0.5], [0.2, 0.15], [0.8, 0.15], [0.2, 0.85], [0.8, 0.85]]) {
        const top = document.elementFromPoint(r.x + r.width * x, r.y + r.height * y);
        if (top && top !== at && !at.contains(top) && !top.contains(at)) return true;
      }
      return Boolean(document.querySelector('dialog:modal')) && !at.closest('dialog');
    };
    const look = () => {
      frame = undefined;
      if (gone) return;
      const r = at.isConnected && at.checkVisibility() ? at.getBoundingClientRect() : undefined;
      const shown = Boolean(r && r.width > 1 && r.height > 1);
      const put = { ...now, shown, ...(shown ? { rect: { x: r.x + at.clientLeft, y: r.y + at.clientTop, width: at.clientWidth, height: at.clientHeight }, under: covered(r) } : {}) };
      const text = JSON.stringify(put);
      if (text === sent) return;
      sent = text;
      call('chat.put', key, put).catch(report);
    };
    const soon = () => (frame ??= requestAnimationFrame(look));
    const size = new ResizeObserver(look);
    size.observe(at);
    const moves = ['scroll', 'transitionrun', 'transitionend', 'animationend', 'click', 'keyup', 'toggle', 'close'];
    for (const type of moves) document.addEventListener(type, soon, true);
    window.addEventListener('resize', look);
    // What none of those tells (a part above it that grew).
    const timer = setInterval(() => document.hidden || look(), 400);
    chatEvents.set(key, (event, data) => (heard.get(event) || []).forEach((fn) => fn(data)));
    look();
    return Object.freeze({
      /** Another chat, note or codes: only what you name changes. */
      update(next) {
        now = { ...now, ...next };
        look();
      },
      /** The page drew itself again: the chat is over this element now. */
      move(next) {
        if (next === at) return soon();
        size.unobserve(at);
        at = next;
        size.observe(at);
        look();
      },
      write: (text) => call('chat.write', key, text),
      /** The keyboard goes to its message box. Needs "beluga". */
      focus: () => call('chat.focus', key),
      /** on('start', (chat) => …): a new chat began. on('ref', (code) => …): one of your codes was clicked. */
      on(event, fn) {
        heard.set(event, [...(heard.get(event) || []), fn]);
      },
      close() {
        if (gone) return;
        gone = true;
        clearInterval(timer);
        size.disconnect();
        for (const type of moves) document.removeEventListener(type, soon, true);
        window.removeEventListener('resize', look);
        chatEvents.delete(key);
        call('chat.drop', key).catch(report);
      },
    });
  };
  window.beluga = Object.freeze({
    /** Resolves with the context once Beluga has said hello. */
    ready,
    get context() {
      return context;
    },
    /** on('context' | 'state' | 'command' | 'toolbar' | 'storage', fn) returns a function that stops it. */
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      if (event === 'command' && held) {
        const { data } = held;
        held = undefined;
        setTimeout(() => emit(event, data));
      }
      if (event === 'state') call('state.watch').catch(report);
      return () => listeners.get(event).delete(fn);
    },
    state: () => call('state'),
    open: (to) => call('open', to),
    openExternal: (url) => call('openExternal', url),
    toast: (text, tone) => call('toast', text, tone),
    badge: (place, value) => call('badge', place, value),
    resize: (height) => call('resize', height),
    /** Tabs, buttons and menus in Beluga's own toolbar; on('toolbar', (id) => …) hears a click. */
    toolbar: (toolbar) => call('toolbar', toolbar),
    storage: Object.freeze({
      all: () => call('storage.all'),
      get: (key) => call('storage.get', key),
      set: (key, value) => call('storage.set', key, value),
      remove: (key) => call('storage.set', key, null),
    }),
    /** save(name, text or Blob): the Save panel. A click on <a download> does the same. */
    save,
    copy,
    /** dictate(): Beluga's dictation into the field you are in, or, with { onText(text), onEnd(text, error) }, the words for the page. → { stop, cancel } */
    dictate,
    /** chat(element, { chat, project, note, refs }): Beluga's own chat, over that element. */
    chat,
    /** menu(items, at): Beluga's menu at an element or { x, y }; the id picked, or undefined. */
    menu: (items, at) => {
      const r = at instanceof Element ? at.getBoundingClientRect() : undefined;
      return call('menu', items, r ? { x: r.left, y: r.bottom + 4 } : { x: at.x, y: at.y }).then((id) => id ?? undefined);
    },
    /** confirm({ title, message, confirm, destructive }): Beluga's dialog; true or false. */
    confirm: (question) => call('confirm', question),
    chats: Object.freeze({
      start: (chat) => call('chats.start', chat),
      send: (chat, text) => call('chats.send', chat, text),
    }),
    program: Object.freeze({
      start: (id, project) => call('program.start', id, project),
      stop: (id, project) => call('program.stop', id, project),
    }),
    call: (method, ...args) => call('call', method, args),
    log: (...parts) => post({ method: 'log', args: ['info', parts.map(String).join(' ').slice(0, 4000)] }),
  });
  post({ method: 'hello', args: [] });
})();
`;

/** What a page looks like before its own styles: Beluga's font, colours and controls. In a layer, so any rule of the page's wins. */
export const PAGE_CSS = `@layer beluga {
  *, ::before, ::after { box-sizing: border-box; }
  html { font: 13px/1.5 var(--font, system-ui); color: var(--text); background: transparent; -webkit-font-smoothing: antialiased; }
  body { margin: 0; }
  a { color: var(--accent); }
  button, input, select, textarea { font: inherit; color: inherit; }
  button { min-height: var(--control-h, 22px); padding: 0 12px; border: 0; border-radius: var(--control-radius, 5px); background: var(--control, var(--bg-raised)); box-shadow: var(--control-bezel, 0 0 0 0.5px var(--hairline-strong)); font-size: 13px; white-space: nowrap; cursor: default; transition: background var(--dur-fast, 120ms), transform var(--dur-fast, 120ms) var(--ease-out, ease-out); }
  button:hover { background: var(--control-hover, var(--bg-hover)); }
  button:active { background: var(--control-press, var(--bg-press)); scale: 0.97; }
  button:disabled { opacity: var(--control-disabled, 0.5); scale: none; }
  button.large { min-height: var(--control-h-large, 28px); padding: 0 16px; border-radius: var(--control-radius-large, 6px); }
  button.quiet { background: none; box-shadow: none; color: var(--text-2); }
  button.quiet:hover { background: var(--bg-hover); color: var(--text); }
  button.primary { background: var(--control-accent, var(--accent)); box-shadow: 0 0 0 0.5px var(--control-accent-edge, transparent), var(--control-drop, 0 0 0 transparent); color: var(--on-accent); }
  button.primary:hover { background: var(--control-accent-hover, var(--accent)); }
  button.primary:active { background: var(--control-accent-press, var(--accent)); }
  button.danger, button.danger:hover { background: var(--error-fill, var(--error)); box-shadow: none; color: var(--on-error-fill, #fff); }
  input, select, textarea { min-height: var(--control-h-large, 28px); padding: 4px 8px; border: 0; border-radius: var(--control-radius-large, 6px); outline: none; background: var(--bg-raised); box-shadow: 0 0 0 0.5px var(--hairline-strong); }
  input:is([type='checkbox'], [type='radio'], [type='range'], [type='color']) { min-height: 0; padding: 0; box-shadow: none; accent-color: var(--accent); }
  input:focus-visible, select:focus-visible, textarea:focus-visible { box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--accent) 60%, transparent); }
  ::placeholder { color: var(--text-3); }
  button:focus-visible, a:focus-visible, summary:focus-visible, [tabindex]:focus-visible { outline: none; box-shadow: var(--focus-ring, 0 0 0 3px color-mix(in srgb, var(--accent) 50%, transparent)); }
  hr { border: 0; border-top: 0.5px solid var(--hairline); }
  code, pre { font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.92em; }
  ::selection { background: color-mix(in srgb, var(--accent) 30%, transparent); }
}
`;
