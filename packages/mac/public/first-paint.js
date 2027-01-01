// The window's colours before its code has loaded, so its first frame (index.html) is already light or dark as you
// chose. A classic script: it runs before the page is drawn. src/lib/prefs.ts apply() then sets all of it again.
(() => {
  const root = document.documentElement.dataset;
  let prefs = {};
  try {
    prefs = JSON.parse(localStorage.getItem('beluga.prefs.v1')) || {};
  } catch {
    // Nothing saved, or not readable: the system's own look.
  }
  const chosen = prefs.appearance === 'light' || prefs.appearance === 'dark';
  root.theme = chosen ? prefs.appearance : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  if (!('__TAURI_INTERNALS__' in globalThis)) return;
  root.app = 'tauri';
  // Only a Mac's window has a blur behind it.
  root.transparency = /Mac/.test(navigator.userAgent) && !prefs.reduceTransparency ? 'full' : 'reduce';
})();
