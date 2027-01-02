// A browser's first visit over the public link (src/daemon/web-pack.ts): everything Beluga starts with, in one answer, put
// where its worker (sw.js) looks. Then the page opens from here, and only its news comes over the link.
(async () => {
  const bar = document.getElementById('bar');
  const say = document.getElementById('say');
  const mb = (n) => (n / 1048576).toFixed(1);
  const go = () => {
    document.cookie = `beluga_ready=1; path=/; max-age=34560000; samesite=strict${location.protocol === 'https:' ? '; secure' : ''}`;
    location.replace('/');
  };
  const pull = async () => {
    const res = await fetch('/__beluga/pack', { credentials: 'same-origin' });
    if (!res.ok || !res.body) throw new Error(String(res.status));
    // Counted unpacked, said as what goes over the air.
    const size = Number(res.headers.get('x-beluga-size')) || 1;
    const zipped = Number(res.headers.get('x-beluga-zipped')) || size;
    const parts = [];
    let have = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      have += value.length;
      bar.value = Math.min(1, have / size);
      say.textContent = `${mb((zipped * Math.min(have, size)) / size)} of ${mb(zipped)} MB`;
    }
    const all = new Blob(parts);
    const length = new DataView(await all.slice(0, 4).arrayBuffer()).getUint32(0);
    const { cache: control, files } = JSON.parse(await all.slice(4, 4 + length).text());
    const cache = await caches.open('beluga-code');
    let at = 4 + length;
    const puts = [];
    for (const f of files) {
      puts.push(cache.put(f.url, new Response(all.slice(at, at + f.size, f.type), { headers: { 'content-type': f.type, 'cache-control': control, 'x-content-type-options': 'nosniff' } })));
      at += f.size;
    }
    if (at !== all.size) throw new Error('short');
    await Promise.all(puts);
  };
  if (!navigator.serviceWorker || !globalThis.caches) return go();
  try {
    await navigator.serviceWorker.register('/sw.js');
    for (let n = 1; ; n++) {
      try {
        await pull();
        break;
      } catch (err) {
        if (n === 4) throw err;
        say.textContent = 'The connection is slow. Trying again…';
        await new Promise((r) => setTimeout(r, 1200 * n));
      }
    }
    await navigator.serviceWorker.ready;
  } catch {
    // It opens all the same, only slower.
  }
  go();
})();
