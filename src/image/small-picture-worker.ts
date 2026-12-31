import { parentPort } from 'node:worker_threads';
import { type SmallPicture, makeSmall } from './small-picture-make.js';

/** Makes one picture smaller per message, off the daemon's own thread. */
parentPort?.on('message', (bytes: Uint8Array) => {
  makeSmall(bytes).then(
    (small) => parentPort?.postMessage(small satisfies SmallPicture | undefined),
    () => parentPort?.postMessage(undefined),
  );
});
