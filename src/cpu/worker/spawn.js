// The Worker of this page, when the page can have one. The URL is written in the form the build looks for (Vite: new Worker(new URL(...), { type: 'module' })).
export function defaultWorkerFactory() {
  if (typeof globalThis.Worker !== 'function') return null;
  return () => new Worker(new URL('./cpu-worker.js', import.meta.url), { type: 'module' });
}
