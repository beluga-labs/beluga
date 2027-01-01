import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';

// A plain .mjs script (no types): what the test uses of it.
const { bundleEngine } = (await import('../scripts/bundle-engine.mjs' as string)) as { bundleEngine(dist: string): Promise<number> };

const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga join-')));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Workers, the version and the voice model are found from a module's own place, which the join moves.
it('a joined module still finds files from where it was, also one loaded later', async () => {
  const dist = path.join(dir, 'dist');
  mkdirSync(path.join(dist, 'core'), { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(path.join(dist, 'cli.js'), "#!/usr/bin/env node\nimport { here } from './core/a.js';\nconst { later } = await import('./core/b.js');\nconsole.log(JSON.stringify([...here, ...later]));\n");
  writeFileSync(path.join(dist, 'core/a.js'), "export const here = [import.meta.dirname, 'import.meta.url'];\n");
  writeFileSync(path.join(dist, 'core/b.js'), "import { fileURLToPath } from 'node:url';\nexport const later = [fileURLToPath(new URL('./w.js', import.meta.url)), import.meta.filename];\n");
  await bundleEngine(dist);
  // The modules aren't needed to start any more.
  rmSync(path.join(dist, 'core'), { recursive: true });
  const said = JSON.parse(execFileSync(process.execPath, [path.join(dist, 'cli.js')], { encoding: 'utf8' })) as string[];
  const core = path.join(dist, 'core');
  expect(said).toEqual([core, 'import.meta.url', path.join(core, 'w.js'), path.join(core, 'b.js')]);
});

// A circle loaded the wrong way round left `undefined` in the shipped engine, and every `machines.*` action failed (3.16.2).
it('does not ship an engine that reads a value before it is set', async () => {
  const dist = path.join(dir, 'circle');
  mkdirSync(dist, { recursive: true });
  writeFileSync(path.join(dist, 'cli.js'), "import { PART } from './part.js';\nconsole.log(PART);\n");
  writeFileSync(path.join(dist, 'part.js'), "import { all } from './table.js';\nexport const PART = { a: () => all() };\n");
  writeFileSync(path.join(dist, 'table.js'), "import { PART } from './part.js';\nexport const TABLE = { ...PART };\nexport const all = () => TABLE;\n");
  await expect(bundleEngine(dist)).rejects.toThrow('reads PART before it is set');
});
