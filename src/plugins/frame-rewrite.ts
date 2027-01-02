/**
 * A program's page, served under a path of Beluga's own address (daemon/web-plugins.ts) instead of at the root of its
 * own port. Its addresses that start with "/" get the path put in front: in what it sends (here) and in what its
 * scripts make while they run (FRAME_SCRIPT, the first script of each page). No Node here: text in, text out.
 */

/** What only Beluga answers under a program's path. */
export const FRAME_PATH = '__beluga/';

/** `/x` but not `//host/x`. `prefix` ends with "/". */
const under = (prefix: string, rooted: string): string => prefix + rooted.slice(1);

export const rewriteCss = (css: string, prefix: string): string =>
  css.replace(/(\burl\(\s*["']?)\/(?!\/)/gi, `$1${prefix}`).replace(/(@import\s+["'])\/(?!\/)/gi, `$1${prefix}`);

/** Module addresses only: everything else a script asks for passes through FRAME_SCRIPT. */
export const rewriteJs = (js: string, prefix: string): string =>
  js.replace(/((?:\bfrom|\bimport)\s*\(?\s*["'])\/(?!\/)/g, `$1${prefix}`);

const ATTR = /(\s(?:src|href|action|formaction|poster|data)\s*=\s*["']?)\/(?!\/)/gi;
const SRCSET = /(\s(?:image)?srcset\s*=\s*)(["'])([\s\S]*?)\2/gi;

/** `first`: put before everything of the page's own. */
export function rewriteHtml(html: string, prefix: string, first: string): string {
  const parts = html
    // The files are changed on the way, so a check of their bytes would refuse them.
    .replace(/\sintegrity\s*=\s*("[^"]*"|'[^']*')/gi, '')
    .replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script>)|(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_all, open?: string, js?: string, close?: string, sOpen?: string, css?: string, sClose?: string) => {
      if (open === undefined) return `${sOpen}${rewriteCss(css ?? '', prefix)}${sClose}`;
      const map = /\btype\s*=\s*["']?importmap/i.test(open);
      return `${open}${map ? (js ?? '').replace(/(:\s*")\/(?!\/)/g, `$1${prefix}`) : rewriteJs(js ?? '', prefix)}${close}`;
    })
    .replace(/<[a-z][^>]*>/gi, (tag) =>
      tag
        .replace(ATTR, `$1${prefix}`)
        .replace(SRCSET, (_a, name: string, q: string, set: string) => `${name}${q}${set.replace(/(^|,\s*)\/(?!\/)/g, `$1${prefix}`)}${q}`),
    );
  const head = /<head[^>]*>/i.exec(parts);
  if (head) return parts.slice(0, head.index + head[0].length) + first + parts.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(parts);
  return doctype ? doctype[0] + first + parts.slice(doctype[0].length) : first + parts;
}

/** Where a redirect of the program goes: under its path while it stays with the program, else as it says. */
export function rewriteLocation(to: string, prefix: string, port: number): string {
  if (to.startsWith('/') && !to.startsWith('//')) return under(prefix, to);
  const own = new RegExp(`^https?://(?:127\\.0\\.0\\.1|localhost):${port}(?=/|$)/?`, 'i');
  return own.test(to) ? prefix + to.replace(own, '') : to;
}

/** What a page's first script is told. */
export interface FrameStart {
  /** The program's path, from "/" to "/". */
  readonly prefix: string;
  /** Its own port, for an address it writes out in full. */
  readonly port: number;
  /** Where the plugin's own files are, which a page may load too: those stay as they are. */
  readonly files: string;
  readonly stored: Readonly<Record<string, string>>;
}

export const frameScript = (start: FrameStart): string => `(${FRAME_SCRIPT})(${JSON.stringify(start).replaceAll('<', '\\u003c')});\n`;

/**
 * The first script of a program's page. The frame has no origin, so it has no storage and no cookies, and an address
 * from the root isn't the program's: each gets its stand-in before the page's own scripts run.
 */
const FRAME_SCRIPT = `(start) => {
  'use strict';
  const { prefix, port, files, stored } = start;
  const own = new RegExp('^(https?|wss?)://(127\\\\.0\\\\.0\\\\.1|localhost):' + port + '(?=[/?#]|$)', 'i');
  const here = location.protocol + '//' + location.host;
  const ws = here.replace(/^http/, 'ws');
  const put = (rest) => (rest.startsWith(files) || rest.startsWith(prefix) || rest + '/' === prefix ? rest : prefix + rest.replace(/^\\//, ''));
  /** An address the page made, as it has to be asked for. */
  const fix = (to) => {
    const url = String(to);
    if (url[0] === '/' && url[1] !== '/') return put(url);
    const mine = own.exec(url);
    if (mine) return (/^ws/i.test(mine[1]) ? ws : here) + put(url.slice(mine[0].length) || '/');
    for (const base of [here, ws]) if (url.startsWith(base) && (url.length === base.length || '/?#'.includes(url[base.length]))) return base + put(url.slice(base.length) || '/');
    return to;
  };
  const wrap = (object, name, make) => {
    const was = object && object[name];
    if (was) object[name] = make(was);
  };
  wrap(window, 'fetch', (was) => (input, init) => {
    if (!(input instanceof Request)) return was.call(window, fix(input), init);
    const url = fix(input.url);
    return was.call(window, url === input.url ? input : new Request(url, input), init);
  });
  wrap(XMLHttpRequest.prototype, 'open', (was) => function (method, url, ...rest) {
    return was.call(this, method, fix(url), ...rest);
  });
  wrap(Navigator.prototype, 'sendBeacon', (was) => function (url, data) {
    return was.call(this, fix(url), data);
  });
  const made = (Was, change) => new Proxy(Was, { construct: (_t, [url, ...rest], as) => Reflect.construct(Was, change(url, rest), as) });
  wrap(window, 'WebSocket', (Was) =>
    made(Was, (url, rest) => {
      const to = String(fix(url));
      return [to[0] === '/' ? ws + to : to.replace(/^http/, 'ws'), ...rest];
    }),
  );
  wrap(window, 'EventSource', (Was) => made(Was, (url, rest) => [fix(url), ...rest]));
  // A frame with no origin may start a worker only from a blob: one that loads the real one.
  const worker = (url, [options]) => {
    const to = new URL(fix(url), location.href).href;
    if (/^(blob|data):/.test(to)) return [to, options];
    const text = options && options.type === 'module' ? 'import ' + JSON.stringify(to) : 'importScripts(' + JSON.stringify(to) + ')';
    return [URL.createObjectURL(new Blob([text], { type: 'text/javascript' })), options];
  };
  wrap(window, 'Worker', (Was) => made(Was, worker));
  wrap(window, 'open', (was) => (url, ...rest) => was.call(window, url === undefined ? url : fix(url), ...rest));
  // Its address can't change in a frame with no origin: what it says is kept, and nothing throws.
  for (const name of ['pushState', 'replaceState'])
    wrap(History.prototype, name, (was) => function (state, title, url) {
      try {
        return was.call(this, state, title, url === undefined || url === null ? url : fix(url));
      } catch {
        return was.call(this, state, title);
      }
    });
  // What the page puts in itself: scripts, styles and pictures made by its own scripts, and what comes in as HTML.
  const NAMES = ['src', 'href', 'action', 'poster', 'data'];
  for (const [Class, name] of [[HTMLScriptElement, 'src'], [HTMLLinkElement, 'href'], [HTMLImageElement, 'src'], [HTMLMediaElement, 'src'], [HTMLSourceElement, 'src'], [HTMLIFrameElement, 'src'], [HTMLAnchorElement, 'href'], [HTMLFormElement, 'action']]) {
    const was = Object.getOwnPropertyDescriptor(Class.prototype, name);
    if (was && was.set) Object.defineProperty(Class.prototype, name, { ...was, set(value) { was.set.call(this, fix(value)); } });
  }
  wrap(Element.prototype, 'setAttribute', (was) => function (name, value) {
    return was.call(this, name, NAMES.includes(String(name).toLowerCase()) ? fix(value) : value);
  });
  const look = (el) => {
    for (const name of NAMES) {
      const value = el.getAttribute(name);
      if (!value) continue;
      const to = fix(value);
      if (to !== value) el.setAttribute(name, to);
    }
  };
  new MutationObserver((all) => {
    for (const { addedNodes } of all)
      for (const node of addedNodes) {
        if (node.nodeType !== 1) continue;
        look(node);
        for (const el of node.querySelectorAll('[src^="/"],[href^="/"],[action^="/"],[poster^="/"]')) look(el);
      }
  }).observe(document, { childList: true, subtree: true });
  // Storage. What localStorage keeps goes to Beluga, which has it ready for the next time; sessionStorage lasts as long as the page.
  let changes = {};
  let cleared = false;
  let timer;
  const send = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!cleared && !Object.keys(changes).length) return;
    const body = JSON.stringify({ ...(cleared ? { clear: true } : {}), set: changes });
    changes = {};
    cleared = false;
    // Plain text, so nothing has to be asked first; keepalive only for what it takes.
    sent(prefix + '${FRAME_PATH}storage', { method: 'POST', body, ...(body.length < 60000 ? { keepalive: true } : {}) }).catch(() => {});
  };
  const sent = window.fetch;
  const changed = (key, value) => {
    if (key === undefined) {
      cleared = true;
      changes = {};
    } else changes[key] = value;
    timer ??= setTimeout(send, 250);
  };
  addEventListener('pagehide', send);
  document.addEventListener('visibilitychange', () => document.hidden && send());
  const storage = (from, tell) => {
    const all = new Map(Object.entries(from));
    const methods = {
      getItem: (key) => all.get(String(key)) ?? null,
      setItem(key, value) {
        all.set(String(key), String(value));
        tell(String(key), String(value));
      },
      removeItem(key) {
        if (all.delete(String(key))) tell(String(key), null);
      },
      clear() {
        all.clear();
        tell();
      },
      key: (i) => [...all.keys()][i] ?? null,
    };
    return new Proxy(methods, {
      get: (_t, name) => (name === 'length' ? all.size : Object.hasOwn(methods, name) ? methods[name] : typeof name === 'string' ? all.get(name) : undefined),
      set: (_t, name, value) => (methods.setItem(name, value), true),
      deleteProperty: (_t, name) => (methods.removeItem(name), true),
      has: (_t, name) => Object.hasOwn(methods, name) || all.has(name),
      ownKeys: () => [...all.keys()],
      getOwnPropertyDescriptor: (_t, name) => (all.has(name) ? { value: all.get(name), writable: true, enumerable: true, configurable: true } : undefined),
    });
  };
  Object.defineProperty(window, 'localStorage', { value: storage(stored, changed), configurable: true });
  Object.defineProperty(window, 'sessionStorage', { value: storage({}, () => {}), configurable: true });
  // The program's own cookies go with its requests by themselves (Beluga keeps them); a script reads and writes only its own.
  const jar = new Map();
  Object.defineProperty(document, 'cookie', {
    configurable: true,
    get: () => [...jar].map(([k, v]) => k + '=' + v).join('; '),
    set(text) {
      const [pair] = String(text).split(';');
      const at = pair.indexOf('=');
      if (at > 0) jar.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    },
  });
}`;
