// The Worker that plays the CPUs' decisions (core.js). The code of each CPU is loaded in it when it is first asked for. Its loaders are the CPUs of catalog.js that have `worker: true`
// (tests/cpu-worker.test.js checks that the two lists are the same).
import { createWorkerCore } from './core.js';

const core = createWorkerCore({ loaders: {
  deepT3: () => import('../deep/deep.mjs'),
  beatZIG: () => import('../zig/beatZIG.mjs'),
  lightZIG: () => import('../zig/lightZIG.mjs'),
  controlZIG: () => import('../zig/controlZIG.mjs')
} });

self.onmessage = async (event) => { self.postMessage(await core.handle(event.data)); };
self.postMessage({ type: 'ready' });
