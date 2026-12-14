// The main thread's side of the Worker: one request at a time is not required, each message has an id and its reply is matched to it. A Worker that does not answer in time, throws, or
// cannot start is dead (`alive` is false and every request waiting is rejected): the caller plays on this thread (src/cpu/index.js).
//
//   createWorkerClient(factory)   factory() -> { postMessage(message), terminate(), onmessage, onerror, onmessageerror } (a browser Worker, or an adapter over another kind of thread)
//   client.call(message, { timeoutMs }) -> Promise of the reply
//   client.post(message)          send without waiting for an answer (drop)
//   client.terminate()
export function createWorkerClient(factory) {
  let worker = null;
  let alive = true;
  let serial = 0;
  const waiting = new Map();   // id -> { resolve, reject, timer }
  const kill = (error) => {
    if (!alive) return;
    alive = false;
    try { worker?.terminate(); } catch { /* it is gone anyway */ }
    for (const { reject, timer } of waiting.values()) { clearTimeout(timer); reject(error); }
    waiting.clear();
  };
  try {
    worker = factory();
    worker.onmessage = (event) => {
      const reply = event.data;
      if (reply?.type === 'ready' || reply?.id === undefined) return;
      const entry = waiting.get(reply.id);
      if (!entry) return;
      waiting.delete(reply.id);
      clearTimeout(entry.timer);
      entry.resolve(reply);
    };
    worker.onerror = (event) => kill(new Error(`worker: ${event?.message ?? 'error'}`));
    worker.onmessageerror = () => kill(new Error('worker: a message could not be read'));
  } catch (error) {
    kill(error);
  }
  return {
    get alive() { return alive; },
    call(message, { timeoutMs = 20000 } = {}) {
      if (!alive) return Promise.reject(new Error('worker: not running'));
      const id = ++serial;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => kill(new Error('worker: no answer in time')), timeoutMs);
        waiting.set(id, { resolve, reject, timer });
        try { worker.postMessage({ ...message, id }); } catch (error) { kill(error); }
      });
    },
    post(message) {
      if (!alive) return;
      try { worker.postMessage({ ...message, id: ++serial }); } catch (error) { kill(error); }
    },
    terminate() { kill(new Error('worker: stopped')); }
  };
}

let shared;
// the Worker of this page, made when it is first asked for (null when the page cannot have one)
export function sharedWorkerClient(factory) {
  if (shared === undefined) {
    const make = factory ?? null;
    shared = make ? createWorkerClient(make) : null;
  }
  return shared !== null && shared.alive ? shared : null;
}
