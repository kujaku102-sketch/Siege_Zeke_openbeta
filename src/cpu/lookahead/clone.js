// The copies of an engine state that a CPU that tries moves ahead works with (sim.js re-draws a state; decide.js tries moves on copies of it). Kept apart from sim.js so that the thread that
// only tries moves (src/cpu/worker) does not carry the code that draws states from the real match.
import { runtimeRng } from '../../game/core/shared.js';

// The copy of the engine state used for trying moves: the engine's own copy for history, without the log, the event list and the
// history (SZbattlefield probe/probe.mjs checks: the same move gives the same state, up to the clock-made choice request ids).
export function leanClone(state) {
  const rng = state.rng;
  const copy = structuredClone({ ...state, rng: null, history: [], log: [], events: [] });
  copy.rng = copy.runtimeContext ? runtimeRng(copy.runtimeContext) : rng;
  return copy;
}

// The same copy, made about three times faster: the compiled effect of every card (a read-only structure the engine only reads) is shared
// with the original instead of copied.
const ZONES = ['deck', 'hand', 'front', 'back', 'registry', 'trash', 'ban'];
export function shareClone(state) {
  const saved = [];                       // one entry per card in traversal order: [had a compiled property, its value]
  const walk = (cards, visit) => { for (const card of cards) { visit(card); walk(card.mounted ?? [], visit); } };
  const each = (root, visit) => { for (const holder of ['player', 'ai']) for (const zone of ZONES) walk(root.players[holder][zone], visit); };
  each(state, (card) => { const had = Object.hasOwn(card, 'compiled'); saved.push([had, card.compiled]); if (had) card.compiled = undefined; });
  let copy;
  try { copy = leanClone(state); }
  finally { let i = 0; each(state, (card) => { const [had, value] = saved[i]; i += 1; if (had) card.compiled = value; }); }
  let i = 0;
  each(copy, (card) => { const [had, value] = saved[i]; i += 1; if (had && value !== undefined) card.compiled = value; });
  return copy;
}
