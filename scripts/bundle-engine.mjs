// The engine's start in a few files instead of 2,000 (scripts/build-sidecar.mjs runs this on the copy it ships).
// Starting the engine used to open about 2,000 small modules. Windows checks each file the first time a program
// opens it, so the first start after an install or an update waited on all of them. Here esbuild joins what the
// `beluga` command loads into dist/cli.js and the chunks beside it. The modules themselves stay in dist/: workers
// (src/core/worker-file.ts) and files found from a module's own place still come from there.
import { readFileSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

/** Plain JavaScript packages the engine loads as it starts. Everything else (native addons, packages that find files beside themselves) stays in node_modules. */
const JOINED = new Set([
  '@hono/node-server', '@leeoniya/ufuzzy', '@leichtgewicht/ip-codec', '@modelcontextprotocol/sdk', '@xterm/addon-unicode11', '@xterm/headless',
  'ajv', 'ajv-formats', 'ansi-regex', 'chokidar', 'content-type', 'dns-packet', 'eventsource', 'eventsource-parser', 'fast-deep-equal', 'fast-uri',
  'get-east-asian-width', 'hono', 'ical.js', 'jpeg-js', 'json-schema-traverse', 'multicast-dns', 'omggif', 'pkce-challenge', 'pngjs', 'readdirp',
  'string-width', 'strip-ansi', 'thunky', 'ws', 'zod', 'zod-to-json-schema',
]);

/** The package a bare import names: `@scope/name/sub` → `@scope/name`. */
const packageOf = (spec) => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');

/** Join `dist/cli.js` and all it loads, in place. → how many files that made. */
export async function bundleEngine(folder) {
  // esbuild names files by their real path.
  const dist = realpathSync(folder);
  const engine = {
    name: 'beluga-engine',
    setup(b) {
      b.onResolve({ filter: /^[^./]/ }, (args) => {
        if (args.kind === 'entry-point' || path.isAbsolute(args.path)) return undefined;
        return JOINED.has(packageOf(args.path)) ? undefined : { path: args.path, external: true };
      });
      // A module's import.meta says where it was before the join, so the files it finds from there are still found.
      b.onLoad({ filter: /\.js$/ }, (args) => {
        const source = readFileSync(args.path, 'utf8');
        if (!source.includes('import.meta.')) return undefined;
        const rel = path.relative(dist, args.path);
        if (rel.startsWith('..') || path.isAbsolute(rel)) return { errors: [{ text: 'This package finds files from its own place: leave it out of JOINED' }] };
        const at = JSON.stringify(rel.split(path.sep).map(encodeURIComponent).join('/'));
        const head = `const __belugaUrl = new URL(${at}, __belugaDist).href, __belugaFile = __belugaToPath(__belugaUrl), __belugaDir = __belugaToPath(new URL('.', __belugaUrl)).replace(/[\\\\/]$/, '');`;
        return { contents: `${head}\n${source.replace(/^#!.*/, '')}`, loader: 'js' };
      });
    },
  };
  const out = path.join(dist, '.joined');
  rmSync(out, { recursive: true, force: true });
  await build({
    entryPoints: [path.join(dist, 'cli.js')],
    absWorkingDir: dist,
    outdir: out,
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    chunkNames: 'engine-[hash]',
    legalComments: 'none',
    logLevel: 'warning',
    define: { 'import.meta.url': '__belugaUrl', 'import.meta.filename': '__belugaFile', 'import.meta.dirname': '__belugaDir' },
    banner: {
      js: "import { createRequire as __belugaRequire } from 'node:module'; import { fileURLToPath as __belugaToPath } from 'node:url'; const require = __belugaRequire(import.meta.url), __belugaDist = import.meta.url;",
    },
    plugins: [engine],
  });
  const files = readdirSync(out);
  for (const f of files) renameSync(path.join(out, f), path.join(dist, f));
  rmSync(out, { recursive: true, force: true });
  return files.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  console.log(`engine: ${await bundleEngine(path.resolve(process.argv[2]))} files`);
}
