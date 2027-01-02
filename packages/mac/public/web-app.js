// Beluga as an installed web app (docs/web.md, Installing it), for the whole Beluga's page and Companion's: its worker
// (sw.js), what it was opened for (a shortcut, a notification), the browser's own offer to install, and the picture an
// iPhone shows while it opens. Nothing in the desktop app, nor in the phone app's web view.
(() => {
  const block = document.getElementById('beluga-web');
  let web;
  try {
    web = JSON.parse(block.textContent);
  } catch {
    return;
  }
  if (web.phone) return;

  // ---- what it was opened for: kept for the page to take when it's up, and out of the address
  const GO = 'beluga.go';
  const leave = (to) => {
    try {
      sessionStorage.setItem(GO, JSON.stringify(to));
    } catch {
      // No storage here: it opens where it opens.
    }
  };
  const query = new URLSearchParams(location.search);
  const told = /^#go=(.+)$/.exec(location.hash);
  if (query.has('do')) leave({ do: query.get('do') });
  if (told) {
    try {
      leave(JSON.parse(decodeURIComponent(told[1])));
    } catch {
      // Not ours.
    }
  }
  if (query.has('do') || query.has('home') || query.has('here') || query.has('hand') || told) history.replaceState(history.state, '', location.pathname);

  // ---- installing, and notifications with the page closed (src/shared/web-app.ts says what each does)
  const say = (name) => document.dispatchEvent(new Event(name));
  const kept = (key, value) => {
    try {
      if (value === undefined) return localStorage.getItem(key);
      localStorage.setItem(key, value);
    } catch {
      // No storage here.
    }
    return null;
  };
  let offer;
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    offer = e;
    say('beluga:install');
  });
  const workers = navigator.serviceWorker;
  const iPhone = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone), (display-mode: window-controls-overlay)').matches;
  addEventListener('appinstalled', () => {
    offer = undefined;
    kept('beluga.app.install', 'done');
    say('beluga:install');
  });
  const post = (body) => fetch('/push', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => (r.ok ? undefined : r.json().then((b) => Promise.reject(new Error(b.error)))));
  const PREFS = 'beluga.app.notify';
  const prefs = () => JSON.parse(kept(PREFS) || 'null') || undefined;
  const same = (a, b) => a && a.byteLength === b.length && new Uint8Array(a).every((v, i) => v === b[i]);
  const subscribed = async () => (await workers?.getRegistration())?.pushManager?.getSubscription();
  /** This browser's subscription, told to the computer (again: it may have forgotten it with a session, or have a new key). */
  const subscribe = async () => {
    const reg = await workers.ready;
    const { key } = await fetch('/push', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : Promise.reject(new Error('Your computer didn’t answer.'))));
    const raw = Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
    let sub = await reg.pushManager.getSubscription();
    if (sub && !same(sub.options.applicationServerKey, raw)) sub = void (await sub.unsubscribe());
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
    const { endpoint, keys } = sub.toJSON();
    const chosen = prefs();
    await post({ subscription: { endpoint, keys }, ...(chosen ? { prefs: chosen } : {}) });
  };
  // Just let in by scanning a code (the door page says so): the phone is led on to its Home Screen, once.
  let connecting = false;
  try {
    connecting = !standalone && sessionStorage.getItem('beluga.connect') === '1';
    sessionStorage.removeItem('beluga.connect');
  } catch {
    // No storage here.
  }
  const app = {
    standalone,
    connecting,
    // A phone being connected finds its computer by itself later, whatever becomes of this address.
    moves: !connecting && web.direct === undefined && location.hostname.endsWith('.trycloudflare.com'),
    way: () => (offer ? 'prompt' : iPhone ? (/Safari\//.test(navigator.userAgent) || standalone ? 'iphone' : 'inside') : /; wv\)/.test(navigator.userAgent) ? 'inside' : 'menu'),
    install: async () => {
      if (!offer) return false;
      const asked = offer;
      offer = undefined;
      await asked.prompt();
      const { outcome } = await asked.userChoice;
      say('beluga:install');
      return outcome === 'accepted';
    },
    pushState: async () => {
      if (!workers || !('PushManager' in globalThis) || !('Notification' in globalThis)) return iPhone && !standalone && isSecureContext ? 'needs-install' : 'none';
      if (Notification.permission === 'denied') return 'blocked';
      return Notification.permission === 'granted' && (await subscribed()) ? 'on' : 'off';
    },
    pushOn: async (chosen) => {
      if (chosen) kept(PREFS, JSON.stringify(chosen));
      // First of all, while it's still your tap.
      if ((await Notification.requestPermission()) !== 'granted') return Notification.permission === 'denied' ? 'blocked' : 'off';
      await subscribe();
      return 'on';
    },
    pushOff: async () => {
      await (await subscribed())?.unsubscribe();
      await post({ off: true });
    },
    pushPrefs: (chosen) => {
      kept(PREFS, JSON.stringify(chosen));
      void subscribed().then((sub) => (sub ? subscribe() : undefined)).catch(() => undefined);
    },
    suggest: async () => {
      if (!workers) return undefined;
      if (standalone) return kept('beluga.app.ask') ? undefined : (await app.pushState()) === 'off' ? 'notify' : undefined;
      return kept('beluga.app.install') || Number(kept('beluga.app.visits')) < 2 ? undefined : 'install';
    },
    offered: (what) => void kept(what === 'install' ? 'beluga.app.install' : 'beluga.app.ask', 'said'),
    badge: (count) => void (count ? navigator.setAppBadge?.(count) : navigator.clearAppBadge?.())?.catch(() => undefined),
  };
  globalThis.belugaApp = app;
  try {
    if (!sessionStorage.getItem('beluga.app.visit')) {
      sessionStorage.setItem('beluga.app.visit', '1');
      kept('beluga.app.visits', String(Number(kept('beluga.app.visits')) + 1));
    }
  } catch {
    // No storage here: nothing is offered by itself.
  }

  // Opened from the Home Screen for the first time: the computer's screen hears that this phone is all set.
  if (standalone && !kept('beluga.app.home'))
    fetch('/home', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).then((r) => void (r.ok && kept('beluga.app.home', '1')), () => undefined);

  // An iPhone shows nothing but white while an app on the Home Screen opens, unless the page had a picture of exactly its
  // screen when it was added: Beluga's background with its icon, made here for this phone.
  if (iPhone && !standalone) {
    const icon = new Image();
    icon.onload = () => {
      const [w, h, r] = [Math.min(screen.width, screen.height), Math.max(screen.width, screen.height), devicePixelRatio];
      for (const [scheme, bg] of [['light', '#f4f5f9'], ['dark', '#1e1e21']]) {
        const canvas = Object.assign(document.createElement('canvas'), { width: w * r, height: h * r });
        const c = canvas.getContext('2d');
        c.fillStyle = bg;
        c.fillRect(0, 0, w * r, h * r);
        c.drawImage(icon, ((w - 96) / 2) * r, ((h - 96) / 2) * r, 96 * r, 96 * r);
        document.head.append(Object.assign(document.createElement('link'), { rel: 'apple-touch-startup-image', media: `(prefers-color-scheme: ${scheme})`, href: canvas.toDataURL('image/png') }));
      }
    };
    icon.src = '/icons/icon-192.png';
  }

  // ---- the worker (only over https or on this computer itself: browsers have none elsewhere)
  if (!workers) return;
  workers.addEventListener('message', ({ data }) => {
    // This browser isn't let in any more (or has to give the password): its door is where this page comes from now.
    if (data.t === 'door') return location.reload();
    if (data.t !== 'go') return;
    leave(data.to);
    say('beluga:go');
  });
  const tell = (m) => void workers.ready.then((r) => r.active?.postMessage(m)).catch(() => undefined);
  let start;
  try {
    start = localStorage.getItem('beluga.start');
  } catch {
    // None.
  }
  // After the page's own work: what it loaded with is kept for the next time.
  addEventListener('load', () => setTimeout(() => {
    workers.register('/sw.js', { updateViaCache: 'none' }).then(() => tell({ t: 'here', start, page: location.pathname }), () => undefined);
    // Notifications were on here: the computer hears where to send them again, in case it forgot.
    void app.pushState().then((s) => (s === 'on' ? subscribe() : undefined)).catch(() => undefined);
  }, 2_000));
})();
