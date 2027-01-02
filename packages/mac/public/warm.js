// The phone app keeps Full Beluga's files ahead of time (src/daemon/web-page.ts warmRoute): each is fetched once, a few at
// a time so the app's own work on the same link isn't held up, and the web view keeps it. Then it says it's done.
(async () => {
  const files = JSON.parse(document.getElementById('files').textContent);
  const next = files.values();
  let failed = 0;
  const worker = async () => {
    for (const file of next) {
      try {
        const res = await fetch(file);
        if (!res.ok) failed++;
        await res.arrayBuffer();
      } catch {
        failed++;
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  globalThis.ReactNativeWebView?.postMessage(JSON.stringify({ t: 'warm', files: files.length, failed }));
})();
