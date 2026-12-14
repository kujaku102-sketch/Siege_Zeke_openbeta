// the CPUs a Worker can play, as src/cpu/worker/cpu-worker.js lists them (tests/cpu-worker.test.js checks the two against the catalog)
export const WORKER_LOADERS = {
  deepT3: () => import('../../src/cpu/deep/deep.mjs'),
  beatZIG: () => import('../../src/cpu/zig/beatZIG.mjs'),
  lightZIG: () => import('../../src/cpu/zig/lightZIG.mjs'),
  controlZIG: () => import('../../src/cpu/zig/controlZIG.mjs')
};
