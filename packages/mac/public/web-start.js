// A browser on Beluga's web port (docs/web.md), before anything else in the page. The daemon put a data block in the
// page (#beluga-web); in the app, and on the development server, there is none and this does nothing.
(() => {
  const block = document.getElementById('beluga-web');
  if (!block) return;
  let web;
  try {
    web = JSON.parse(block.textContent);
  } catch {
    return;
  }

  // 0. A phone's browser that starts in Companion (its Settings), unless this tab came here on purpose (docs/web.md).
  try {
    if (web.companion && !web.phone && location.pathname === '/' && !location.hash && localStorage.getItem('beluga.start') === 'companion' && !sessionStorage.getItem('beluga.start.full')) return location.replace('/companion/');
  } catch {
    // No storage here: it starts where it is.
  }

  // Kept here for another computer's Beluga at this same address (a port on this phone, an SSH line): none of it is
  // this one's, and what you wrote there must not go here.
  try {
    const was = localStorage.getItem('beluga.web.home');
    if (web.home && was && was !== web.home) localStorage.clear();
    if (web.home) localStorage.setItem('beluga.web.home', web.home);
  } catch {
    // No storage here.
  }

  // 1. The same Beluga as on the computer: its window's choices, unless this browser has one of its own. A value this
  //    browser still has as it was given follows the computer; one you changed here stays (src/shared/window-seed.ts).
  const GIVEN = 'beluga.web.given.v1';
  const PREFS = 'beluga.prefs.v1';
  const parse = (text) => {
    try {
      const value = JSON.parse(text);
      return value && typeof value === 'object' ? value : {};
    } catch {
      return {};
    }
  };
  try {
    const seed = web.window || {};
    const given = parse(localStorage.getItem(GIVEN));
    for (const [key, value] of Object.entries(seed)) {
      const mine = localStorage.getItem(key);
      if (key !== PREFS) {
        if (mine === null || mine === given[key]) localStorage.setItem(key, value);
        continue;
      }
      const own = parse(mine);
      const before = parse(given[PREFS]);
      const next = { ...own };
      for (const [name, v] of Object.entries(parse(value))) {
        if (own[name] === undefined || JSON.stringify(own[name]) === JSON.stringify(before[name])) next[name] = v;
      }
      localStorage.setItem(PREFS, JSON.stringify(next));
    }
    // Been through on the computer: this browser isn't asked again, also when an older page left it half done here.
    if (/"how":"(finished|skipped)"/.test(seed['beluga.onboarding.v1'] || '')) {
      localStorage.setItem('beluga.onboarding.v1', seed['beluga.onboarding.v1']);
      localStorage.removeItem('beluga.onboarding.place.v1');
    }
    localStorage.setItem(GIVEN, JSON.stringify(seed));
  } catch {
    // No storage here: Beluga's own defaults.
  }

  // 2. The socket opens now, while the code is still on its way, so Beluga's state loads beside it instead of after
  //    it. lib/web-socket.ts takes it over (and drops it when it would have said hello differently).
  //    `belugaScreen`: this page's own secret id, so that after a drop it goes on where it was (src/ipc/coming-back.ts).
  try {
    const screen = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    globalThis.belugaScreen = screen;
    const caps = ['copyText', 'notify', 'openExternal', 'zoom', 'raise', 'drawPreview', 'mayReload'];
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?gz=1`);
    ws.binaryType = 'arraybuffer';
    const got = [];
    ws.onmessage = (e) => got.push(e.data);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', token: web.token, ipc: web.ipc, kind: 'mac', version: web.version, caps, resume: { screen } }));
    globalThis.belugaEarlySocket = { ws, got, caps };
  } catch {
    // The page opens its own, a moment later.
  }
})();
