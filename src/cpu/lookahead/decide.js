// The decision a CPU that looks ahead is given (see sim.js, host.js). It is made from a packet of plain data, on whatever thread the CPU runs: the main thread (host.js `open`) or a Worker
// (src/cpu/worker). Nothing here reads the match: the packet holds the re-drawn states (what the seat cannot see is re-drawn: sim.js), the names the seat's own query gives its cards, and
// the match's public frame. The trusted side that holds the real match (host.js) makes the packet; it is the only place that does.
//
//   packet = {
//     seat, me, seatIds         the deciding seat, its side in the engine states ('player' | 'ai'), the two seats
//     metadata                  the match's public frame (host.js `frameOf`): matchId, seatIds, rule and card versions, the start options that are not a deck
//     world(k) | worlds         re-drawn state k (a function, lazily, or an array already drawn)
//     samples                   how many re-drawn states are offered (informational; asking for another one than were drawn is an error)
//     refs                      { engine uid: the runtime's name for that card } for the cards the seat can name (or a function that makes it, once, when a move is first turned into an intent)
//     reads                     'basic' | { mode: 'basic' | 'full', weights, budget }
//   }
//
//   decision.me          'player' | 'ai': the seat's side in the engine states below
//   decision.moves       the seat's moves: [{ id, type, uids, zone, targetKind }]  (moves.js; the real engine calls and actions stay on this side)
//   decision.unsupported the types of candidates that have no engine call yet (so nothing is silently dropped)
//   decision.samples     how many re-drawn states there are
//   decision.now(k)      re-drawn state k: what the seat cannot see is re-drawn (sim.js); read it, do not keep it
//   decision.after(id,k) a copy of re-drawn state k with move `id` applied, or null if the engine refuses it
//   decision.branch(state, who)  the moves of 'me' or 'opp' on any state this decision handed out (a result of after() or branch().after()): { moves, after(id) }. This is how a CPU
//                        reads further than one move; the states are all re-drawn ones, nothing of the real match is in them.
//   decision.intent(id)  the runtime intent for move `id`, to be returned from choose()
//   decision.elapsedMs() time since the decision was opened
//
// `reads` is 'basic' (the moves and the states beatZIG gen3 was made with) or { mode: 'basic' | 'full', weights, budget }: full also reads a Sp, a card executed from the registry, a card effect,
// mounting and the other redeploys as moves (moves.js), and answers the windows a move leaves open before it hands the state out (windows.js, with the weights the CPU gave, and at most
// `budget` tries; 0 = the way the game's own CPU answers them).
//
// A state is handed out as a view of it (see `showing` below): the cards of both sides' zones, the STR and memory, whose turn it is, who has won. The rest of the engine state (windows,
// choices waiting, events, texts) stays on this side: it is what the engine tries a move on, and a CPU that reads ahead has no use for it.
//
// A deadline (`deadlineAt`, the clock of performance.now()) ends the decision from here: past it, the next call that would try a move throws LookaheadDeadline. The CPU's own code does not know
// of it and is not edited; the runner that called it catches the error and has another CPU play (src/cpu/worker/core.js).
import { applyPreparedRuntimeAction } from '../../game/runtime/transaction-actions.js';
import { hydrateCard } from '../../game/core/prepare.js';
import { catalog as moveCatalog, engineContext } from './candidates.js';
import { expand } from './moves.js';
import { settleWindows } from './windows.js';
import { shareClone } from './clone.js';

const now = () => globalThis.performance.now();

export class LookaheadDeadline extends Error {
  constructor() { super('lookahead: the time for this decision is over'); this.name = 'LookaheadDeadline'; }
}

// A state, as a CPU is handed it: the cards of both sides' zones (with their STR and memory), whose turn it is, who has won. It is a view; the engine state it shows stays here.
const shown = new WeakMap();
// delayedEffects: the cards a delayed effect will destroy (type and card uid only, the uid being the re-drawn state's: references.js), which the evaluation of a CPU that reads the effects of cards counts out
const showing = (state) => {
  const doomed = (state.delayedEffects ?? []).filter((effect) => effect.type === 'destroy_card' && typeof effect.cardUid === 'string').map((effect) => Object.freeze({ type: effect.type, cardUid: effect.cardUid }));
  const view = Object.freeze({ players: state.players, winner: state.winner, active: state.active, turnNumber: state.turnNumber, phase: state.phase, firstPlayer: state.firstPlayer, mode: state.mode, delayedEffects: Object.freeze(doomed) });
  shown.set(view, state);
  return view;
};
// the engine state behind a view this decision handed out (a state that is not one is an error: a CPU cannot make a state of its own to try moves on)
const stateOf = (view) => {
  const state = shown.get(view);
  if (!state) throw new Error('lookahead: not a state of this decision');
  return state;
};
// for the tests of this folder: the state behind a view
export const engineStateBehind = stateOf;

export function decide(packet, { deadlineAt = null } = {}) {
  const started = now();
  const { seat, me, seatIds, metadata, reads = 'basic', samples = 4 } = packet;
  const readMode = typeof reads === 'string' ? reads : (reads?.mode ?? 'basic');
  const world = typeof packet.world === 'function' ? packet.world : (k) => {
    if (!Array.isArray(packet.worlds) || k >= packet.worlds.length) throw new Error(`lookahead: re-drawn state ${k} was not drawn for this decision`);
    return packet.worlds[k];
  };
  const states = [];
  const sample = (k) => states[k] ??= world(k);
  const sampleViews = [];
  const sampleView = (k) => sampleViews[k] ??= showing(sample(k));
  const onTime = () => { if (deadlineAt !== null && now() > deadlineAt) throw new LookaheadDeadline(); };
  const settled = (copy) => (readMode === 'full' ? settleWindows(copy, { me, weights: reads?.weights, clone: shareClone, budget: reads?.budget }) : copy);

  // The engine's own checks (can this card be played here?) may write to the state they are given (a log line, a message), so moves are
  // found on a copy of the first re-drawn state (the set is the same as on the real state), never on the real match.
  const planned = shareClone(sample(0));
  const context = engineContext(planned, metadata, seat);
  const entries = context.allowed ? moveCatalog(planned, metadata, seat) : [];
  const expanded = expand(context, entries, { reads: readMode });
  // Moves that differ only in which free slot of a zone they take are the same move for a CPU that looks one move ahead: one of each is kept.
  const seen = new Set();
  const moves = expanded.moves.filter((move) => {
    if (seen.has(move.key)) return false;
    seen.add(move.key);
    return true;
  }).map((move, id) => ({ ...move, id }));
  const unsupported = expanded.unsupported;

  // The runtime's names for cards (needed only to hand out the chosen move), built once and only when a move is first turned into an intent.
  let refs = null;
  const refsNow = () => refs ??= (typeof packet.refs === 'function' ? packet.refs() : (packet.refs ?? {}));
  const rename = (value) => {
    const table = refsNow();
    const walk = (item) => typeof item === 'string' ? (Object.hasOwn(table, item) ? table[item] : item)
      : Array.isArray(item) ? item.map(walk) : item !== null && typeof item === 'object' ? Object.fromEntries(Object.entries(item).map(([k, v]) => [k, walk(v)])) : item;
    return walk(value);
  };

  const apply = (copy, move) => {
    const result = applyPreparedRuntimeAction(copy, move.adapter, { metadata, referenceState: null });
    return result.ok && ['applied-complete', 'applied-awaiting-input'].includes(result.value.kind) ? settled(copy) : null;
  };

  return {
    me,
    // zone (where a card goes) and targetKind (what an attack goes for) are public parts of the move; the action itself stays on this side
    moves: moves.map(({ id, type, uids, action }) => ({ id, type, uids, zone: action.destination?.zone ?? null, targetKind: action.target?.kind ?? null })),
    unsupported,
    samples,
    now: (k) => { onTime(); return sampleView(k); },
    after(id, k) {
      onTime();
      const move = moves[id];
      const done = move ? apply(shareClone(sample(k)), move) : null;
      return done === null ? null : showing(done);
    },
    // the moves of one side on a state of this decision (a re-drawn one, or one reached from it by moves). Nothing is offered when it is not that side's turn or a choice is open.
    branch(shownState, who) {
      onTime();
      const state = stateOf(shownState);
      const seatFor = who === 'me' ? seat : seatIds[seatIds[0] === seat ? 1 : 0];
      // a card drawn from a re-drawn deck has no compiled effect yet (the deck cards are not hydrated): the cards in hand get it before their moves are looked for
      for (const holder of ['player', 'ai']) { const cards = state.players[holder].hand; cards.forEach((card, index) => { if (!card.compiled) cards[index] = hydrateCard(card); }); }
      const copy = shareClone(state);
      const ctx = engineContext(copy, metadata, seatFor);
      const found = ctx.allowed ? moveCatalog(copy, metadata, seatFor) : [];
      const expandedHere = expand(ctx, found, { reads: readMode });
      const seenHere = new Set();
      const list = expandedHere.moves.filter((move) => {
        if (seenHere.has(move.key)) return false;
        seenHere.add(move.key);
        return true;
      }).map((move, id) => ({ ...move, id }));
      return {
        moves: list.map(({ id, type, uids, action }) => ({ id, type, uids, zone: action.destination?.zone ?? null, targetKind: action.target?.kind ?? null })),
        after(id) {
          onTime();
          const move = list[id];
          const done = move ? apply(shareClone(state), move) : null;
          return done === null ? null : showing(done);
        }
      };
    },
    intent(id, { commandId, expectedRevision }) {
      const move = moves[id];
      if (!move) return null;
      return { commandId, expectedRevision, action: rename(move.action) };
    },
    elapsedMs: () => now() - started
  };
}
