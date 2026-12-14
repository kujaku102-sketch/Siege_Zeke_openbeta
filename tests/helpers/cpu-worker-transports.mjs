// Two stand-ins for the browser's Worker, for tests and the bench (each is a `factory` for src/cpu/worker/client.js createWorkerClient):
//   nodeWorkerFactory()                 a thread of its own (worker_threads) running src/cpu/worker/core.js: what the page's Worker is, on Node
//   inProcessWorkerFactory({ seen })    the same core in this thread, with every message copied (structured clone) in both directions, as a thread would receive it; `seen` is given
//                                       each message that goes to the core, a copy of what it is sent. Fast, and the messages can be read.
import { Worker } from 'node:worker_threads';
import { createWorkerCore } from '../../src/cpu/worker/core.js';
import { WORKER_LOADERS } from './cpu-worker-loaders.mjs';

export function nodeWorkerFactory() {
  return () => {
    const thread = new Worker(new URL('./node-cpu-worker-entry.mjs', import.meta.url));
    thread.unref();
    const adapter = { postMessage: (message) => thread.postMessage(message), terminate: () => thread.terminate(), onmessage: null, onerror: null, onmessageerror: null };
    thread.on('message', (data) => adapter.onmessage?.({ data }));
    thread.on('error', (error) => adapter.onerror?.({ message: String(error?.message ?? error) }));
    thread.on('messageerror', () => adapter.onmessageerror?.());
    return adapter;
  };
}

export function inProcessWorkerFactory({ seen = null, loaders = WORKER_LOADERS } = {}) {
  return () => {
    const core = createWorkerCore({ loaders });
    let stopped = false;
    const adapter = {
      onmessage: null, onerror: null, onmessageerror: null,
      terminate() { stopped = true; },
      postMessage(message) {
        const copy = structuredClone(message);
        seen?.(copy);
        setImmediate(async () => {
          const reply = structuredClone(await core.handle(copy));
          if (!stopped) adapter.onmessage?.({ data: reply });
        });
      }
    };
    return adapter;
  };
}
