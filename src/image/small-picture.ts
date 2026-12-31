import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { type SmallPicture, makeSmall } from './small-picture-make.js';

/** A picture that takes longer goes as it is, its wait for the ones before it included: no message waits longer than this. */
const GIVE_UP_MS = 3_000;
/** A picture that takes the decoder more than this ends the worker, not the daemon, and goes as it is. */
const MAX_HEAP_MB = 512;

let on = true;
let worker: Worker | undefined;
/** Pictures take turns. */
let last: Promise<unknown> = Promise.resolve();

/** Settings › Advanced › Limits › Smaller pictures for agents. */
export function configureSmallPictures(wanted: boolean): void {
  on = wanted;
}

/**
 * The picture `bytes` as a smaller WebP for an agent. Undefined: use it as it is (the setting is off, it can't
 * be read, it took too long, or see makeSmall). Never throws.
 */
export function smallPicture(bytes: Uint8Array): Promise<SmallPicture | undefined> {
  if (!on) return Promise.resolve(undefined);
  const until = Date.now() + GIVE_UP_MS;
  const mine = last.then(() => inBackground(bytes, until - Date.now())).catch(() => undefined);
  last = mine;
  return mine;
}

async function inBackground(bytes: Uint8Array, ms: number): Promise<SmallPicture | undefined> {
  if (ms <= 0) return undefined;
  const w = getWorker();
  if (!w) return makeSmall(bytes);
  return new Promise((resolve) => {
    const done = (small: SmallPicture | undefined): void => {
      clearTimeout(timer);
      w.off('message', done);
      w.off('error', lost);
      w.off('exit', lost);
      resolve(small);
    };
    const lost = (): void => {
      worker = undefined;
      done(undefined);
    };
    const timer = setTimeout(() => {
      // Nothing outside can interrupt it: the next picture gets a new worker.
      lost();
      void w.terminate();
    }, ms);
    w.on('message', done);
    w.on('error', lost);
    w.on('exit', lost);
    // Listening keeps the process open: an idle worker must not.
    w.unref();
    w.postMessage(bytes);
  });
}

function getWorker(): Worker | undefined {
  if (worker) return worker;
  const url = new URL('./small-picture-worker.js', import.meta.url);
  // From source (tests, tsx) there is no compiled worker: it is made here instead.
  if (!existsSync(fileURLToPath(url))) return undefined;
  const w = new Worker(url, { execArgv: [], resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB } });
  // One that dies between two pictures: the next one starts another.
  w.on('error', () => undefined);
  w.on('exit', () => {
    if (worker === w) worker = undefined;
  });
  return (worker = w);
}
