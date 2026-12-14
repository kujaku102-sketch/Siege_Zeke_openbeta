// 「考え中」 near the opponent, only for a CPU decision that takes long (文豪, 2026-12-14: 「遅い時だけ出す」; the
// opponent's turn itself needs no sign, 2026-11-02). It hears the CPU's start / end (createCpu onThinking) and shows
// once a decision has gone SHOW_AFTER_MS without its end; one that ends sooner never shows, not even for a frame. The
// end, the match's end and leaving the match take it away with its timer. DOM-free: `show(on)` is told each change.
export const THINKING_SHOW_AFTER_MS = 600;

export function createThinkingShow({ show, delay = THINKING_SHOW_AFTER_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null;
  let shown = false;
  let closed = false;
  const hide = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    if (shown) { shown = false; show(false); }
  };
  return Object.freeze({
    // { phase: 'start' | 'end', ... } (src/cpu/index.js); a start while one is under way starts the wait again
    hear(signal) {
      if (closed) return;
      hide();
      if (signal?.phase !== 'start') return;
      timer = setTimer(() => { timer = null; if (closed) return; shown = true; show(true); }, delay);
    },
    // the match is over or left: nothing more is shown
    close() { hide(); closed = true; },
    shown: () => shown
  });
}
