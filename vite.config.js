import { writeFileSync } from "node:fs";
import { defineConfig } from "vite";

// The build (scripts/build-public.mjs) asks which files Vite itself emitted under a name that carries the hash of their content (the JS chunks and the assets the
// bundle imports); files copied from public/ are not in the bundle. It names a file for the list in SZ_VITE_EMITTED; without it the plugin does nothing.
const emittedList = () => ({
  name: "sz-emitted-list",
  generateBundle(_options, bundle) {
    const target = process.env.SZ_VITE_EMITTED;
    if (!target) return;
    writeFileSync(target, JSON.stringify(Object.values(bundle).filter((item) => item.type === "chunk" || !item.fileName.endsWith(".html")).map((item) => item.fileName).sort()));
  }
});

export default defineConfig({
  plugins: [emittedList()],
  // The engine trace (src/game/engine-trace.js) is for development and tests: every call sits behind `TRACE && tracing()`. A product build fixes TRACE to false,
  // so the trace code is dropped by the build, not by the fact that nothing sets a sink. verify-public-build.mjs checks the built files hold none of it.
  define: { __SZ_TRACE__: false },
  // The CPU's Worker (src/cpu/worker/cpu-worker.js) loads the CPU files with dynamic imports: a module Worker is built as ES (the default, iife, cannot split)
  worker: { format: "es" },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    // The HUD sprite sheets (V092-10) stay separate hashed files under assets/ even though they are
    // small: they are runtime images that verify-public-build checks, not data URLs inside a bundle.
    assetsInlineLimit: file => /[\\/]assets[\\/]ui-sprites[\\/]/.test(file) ? false : undefined,
    rollupOptions: { input: { main: "index.html", pc: "pc/index.html", mobile: "mobile/index.html" } }
  }
});
