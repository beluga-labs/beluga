// node e2e/shipped-server.mjs <port>: the built pages under the app's own security policy, for `npm run e2e:shipped`
// (built with NODE_ENV=development, which keeps the hooks the specs read, like __belugaTerms).
// The dev server sends no policy, so what the policy blocks only failed in the released app (3.16.2's themes).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

const mac = path.resolve(import.meta.dirname, '..');
const dist = path.join(mac, '.shipped/dist');
const { csp } = JSON.parse(readFileSync(path.join(mac, 'src-tauri/tauri.conf.json'), 'utf8')).app.security;
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };

createServer((req, res) => {
  const wanted = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.join(dist, wanted === '/' ? 'index.html' : wanted);
  if (!file.startsWith(dist + path.sep) || !existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end();
  const body = readFileSync(file);
  res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
  if (!file.endsWith('.html')) return void res.end(body);
  // As Tauri does: a <style> in the page gets a nonce, and a policy with a nonce ignores 'unsafe-inline'.
  const html = body.toString();
  const own = html.includes('<style');
  res.setHeader('content-security-policy', own ? csp.replace('style-src ', "style-src 'nonce-page' ") : csp);
  res.end(own ? html.replaceAll('<style', '<style nonce="page"') : html);
}).listen(Number(process.argv[2]), 'localhost');
