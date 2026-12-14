import test from 'node:test';
import assert from 'node:assert/strict';
import { createThinkingShow, THINKING_SHOW_AFTER_MS } from '../src/ui-refresh/cpu-thinking.js';

// A hand-run clock: timers fire only when the test moves time on.
function clock() {
  let now = 0, next = 1;
  const timers = new Map();
  return {
    setTimer: (fn, ms) => { const id = next++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer: id => { timers.delete(id); },
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at <= now && timers.has(id)) { timers.delete(id); timer.fn(); }
      }
    },
    pending: () => timers.size
  };
}
const made = () => {
  const time = clock(), seen = [];
  const thinking = createThinkingShow({ show: on => seen.push(on), setTimer: time.setTimer, clearTimer: time.clearTimer });
  return { time, seen, thinking };
};

test('a decision that ends before the wait never shows, not even once', () => {
  const { time, seen, thinking } = made();
  thinking.hear({ phase: 'start' });
  time.advance(THINKING_SHOW_AFTER_MS - 1);
  thinking.hear({ phase: 'end' });
  time.advance(THINKING_SHOW_AFTER_MS * 3);
  assert.deepEqual(seen, []);
  assert.equal(thinking.shown(), false);
  assert.equal(time.pending(), 0);
});

test('a decision past the wait shows, and its end takes it away', () => {
  const { time, seen, thinking } = made();
  thinking.hear({ phase: 'start' });
  time.advance(THINKING_SHOW_AFTER_MS);
  assert.deepEqual(seen, [true]);
  assert.equal(thinking.shown(), true);
  thinking.hear({ phase: 'end' });
  assert.deepEqual(seen, [true, false]);
});

test('leaving or the match ending takes it away with its timer, and nothing shows after', () => {
  for (const shownFirst of [false, true]) {
    const { time, seen, thinking } = made();
    thinking.hear({ phase: 'start' });
    if (shownFirst) time.advance(THINKING_SHOW_AFTER_MS);
    thinking.close();
    assert.equal(time.pending(), 0);
    thinking.hear({ phase: 'start' });
    time.advance(THINKING_SHOW_AFTER_MS * 3);
    assert.deepEqual(seen, shownFirst ? [true, false] : []);
    assert.equal(thinking.shown(), false);
  }
});

test('a new decision starts the wait again', () => {
  const { time, seen, thinking } = made();
  thinking.hear({ phase: 'start' });
  time.advance(THINKING_SHOW_AFTER_MS / 2);
  thinking.hear({ phase: 'end' });
  thinking.hear({ phase: 'start' });
  time.advance(THINKING_SHOW_AFTER_MS - 1);
  assert.deepEqual(seen, []);
  time.advance(1);
  assert.deepEqual(seen, [true]);
});
