// The test files that can share one load of the app's code. Loading it again for each file was the
// biggest part of a run. A file is simple when its text shows nothing that could leak into the next
// one: no mocks or fake timers, no environment, files, processes or sockets, no helpers. vitest.config.ts runs
// these without isolation, and every other file alone as before. A new test needs no list to be kept.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const LEAKS = /\bvi\.|process\.(env|on|once|chdir|platform)|node:(fs|child_process|net|http|worker_threads|os|module)|from '\.\/|from '\.\.\/(helpers|mesh|factory)|globalThis|Object\.defineProperty|await import|startDaemon|createDemo/;

/** Whether a test file's text is safe to run beside others in one module graph. */
export const isSimple = (text) => !LEAKS.test(text);

/** The simple test files under `root`/tests, relative to `root`, with forward slashes. */
export function simpleFiles(root) {
  return readdirSync(path.join(root, 'tests'), { recursive: true })
    .map((f) => `tests/${String(f).split(path.sep).join('/')}`)
    .filter((f) => f.endsWith('.test.ts') && isSimple(readFileSync(path.join(root, f), 'utf8')))
    .sort();
}
