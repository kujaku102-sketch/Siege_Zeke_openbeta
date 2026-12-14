// The trusted side of a CPU that looks ahead (see sim.js). The session holds the real match; for one decision of one seat it opens a `decision` and gives the CPU only that.
// (A port of SZbattlefield's src/sim-host.mjs; the same names, the same moves, the same draws.)
//
// Two steps, so that the thinking can run on another thread (src/cpu/worker):
//   prepare(...)   the only step that reads the real match: it re-draws the states the CPU may try moves on (sim.js), takes the match's public frame (frameOf), and the names the seat's
//                  query gives its cards (the runtime's, for the cards the seat can name). `transfer(n)` is that as a packet of plain data (n states drawn), which holds nothing the seat
//                  has not seen: no authority, no reference state, no deck list of the other side, no real hidden card.
//   decide(packet) the decision the CPU is given (decide.js): moves, states, the moves tried on them. It reads only the packet.
// `open` is both in one, for a CPU that plays on this thread: open({ authority, seat, deckLimit, reads }) -> decision. `reads` is described in decide.js.
//
// Nothing here gives a CPU the real engine state, the authority, the opponent's hidden cards or the means to reach them.
import { createPlanningContext } from '../../game/runtime/planning-context.js';
import { DECK_OPTIONS } from '../../game/core/setup.js';
import { entriesOf } from './candidates.js';
import { determinize } from './sim.js';
import { decide, engineStateBehind } from './decide.js';

export { engineStateBehind };

const mulberry32 = (seed) => () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = Math.imul(seed ^ (seed >>> 15), seed | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const hashOf = (text) => { let h = 2166136261; for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; };

// The list of the SEAT'S OWN deck: its recipe of [card id, copies] pairs, or the recipe of its deck id (the same way the game builds the deck: setup.js). The other side's deck is never
// looked up: this is the only place a decklist is read.
function ownDeckList(startOptions, me) {
  const recipe = me === 'player' ? startOptions.playerDeckRecipe : startOptions.aiDeckRecipe;
  const id = me === 'player' ? startOptions.playerDeckId : startOptions.aiDeckId;
  return Object.fromEntries(recipe ?? (DECK_OPTIONS[id] ?? (me === 'player' ? DECK_OPTIONS.red : DECK_OPTIONS.yellow)).recipe);
}

// The match's public frame: what the planners and the engine read of the authority's metadata. The start options keep what is not a deck (the deck ids and recipes of the two sides are the
// one thing in them that a seat does not know of the other).
const ZONES = ['deck', 'hand', 'front', 'back', 'registry', 'trash', 'ban'];
const FRAME_START_OPTIONS = ['mode', 'tutorialId', 'playerUserId', 'aiUserId', 'sandboxDeckSetup', 'openingProtocol'];
export function frameOf(metadata) {
  const startOptions = Object.fromEntries(FRAME_START_OPTIONS.filter((key) => Object.hasOwn(metadata.startOptions, key)).map((key) => [key, metadata.startOptions[key]]));
  return { matchId: metadata.matchId, seatIds: [...metadata.seatIds], ruleVersion: metadata.ruleVersion, cardVersion: metadata.cardVersion, startOptions };
}

// authority: the real match (never handed out); seat: the deciding seat; samples: how many re-drawn states to offer;
// deckLimit: how many cards the two decks held when the match began (the identity ledger numbers them first), given by the coordinator that holds the match.
export function prepare({ authority, seat, deckLimit, samples = 4 }) {
  if (!Number.isSafeInteger(deckLimit) || deckLimit < 0) throw new Error('lookahead: deckLimit is the number of cards the decks held at the start');
  const engine = authority.engineState;
  const metadata = authority.metadata;
  const seatIds = metadata.seatIds;
  const me = seat === seatIds[0] ? 'player' : 'ai';
  const ownList = ownDeckList(metadata.startOptions, me);
  const rand = mulberry32(hashOf(`${metadata.matchId}|${authority.revision}|${seat}`));
  const states = [];
  // the states are drawn in the order they are asked for (one stream of draws): a state asked for first is the same whoever asks
  const world = (k) => states[k] ??= determinize(engine, me, seatIds, ownList, deckLimit, rand).state;
  // The runtime's names for cards (needed only to hand out a chosen move), made once and only when a move is first turned into an intent.
  const refs = () => {
    const runtime = createPlanningContext(authority, seat);
    const table = {};
    // (a seat that cannot act now has no names to give, and no move to turn into an intent)
    if (typeof runtime.refFor !== 'function') return table;
    for (const { card } of entriesOf(engine, seatIds).values()) { const ref = runtime.refFor(card); if (ref) table[card.uid] = ref; }
    return table;
  };
  const frame = frameOf(metadata);
  return Object.freeze({
    seat, me, seatIds: [...seatIds], metadata: frame, samples, world, refs,
    // the packet of plain data for a decision that is made elsewhere: the first n re-drawn states (drawn in order) and the names. A state's random generator is a function made from its
    // runtimeContext (sim.js leanClone); it does not travel, and the thread that gets the state makes it again (src/cpu/worker/core.js).
    // The names go with the states: only a card that is in the states under its real uid (one the seat can see) is named. A card that was re-drawn (the seat's own deck, the other side's hand and
    // face-down cards) has a drawn uid in them, and its real uid is not sent.
    transfer(n) {
      for (let k = 0; k < n; k += 1) world(k);
      const worlds = states.slice(0, n);
      const present = new Set();
      const walk = (card) => { present.add(card.uid); for (const child of card.mounted ?? []) walk(child); };
      for (const state of worlds) for (const holder of ['player', 'ai']) for (const zone of ZONES) for (const card of state.players[holder][zone]) walk(card);
      const table = Object.fromEntries(Object.entries(refs()).filter(([uid]) => present.has(uid)));
      return { seat, me, seatIds: [...seatIds], metadata: frame, samples, worlds: worlds.map((state) => ({ ...state, rng: null })), refs: table };
    }
  });
}

export function open({ authority, seat, deckLimit, samples = 4, reads = 'basic' }) {
  const prepared = prepare({ authority, seat, deckLimit, samples });
  return decide({ ...prepared, reads });
}
