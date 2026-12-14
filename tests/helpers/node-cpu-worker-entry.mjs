// The entry of the CPU Worker on a Node thread (the browser's is src/cpu/worker/cpu-worker.js): the same core, the same CPUs, over worker_threads. For the tests and the bench.
import { parentPort } from 'node:worker_threads';
import { createWorkerCore } from '../../src/cpu/worker/core.js';
import { WORKER_LOADERS } from './cpu-worker-loaders.mjs';

const core = createWorkerCore({ loaders: WORKER_LOADERS });
parentPort.on('message', async (message) => { parentPort.postMessage(await core.handle(message)); });
parentPort.postMessage({ type: 'ready' });
