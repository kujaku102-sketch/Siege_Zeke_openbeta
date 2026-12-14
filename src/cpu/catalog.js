// The CPUs a player can choose from, by name. A learned CPU (zig/) is a frozen copy of one made in SZbattlefield: the file that holds its weights is replaced, never edited
// (scripts/import-cpu.mjs copies a release in and writes zig/<line>.frozen.json beside it).
//
// learnedFor: the rules the weights were learned under. A learned CPU is offered only when its rule version is the game's (a changed rule is learned again); a different card
// version is shown but does not stop it (a card's wording is corrected more often than the rules change).
import { RULE_VERSION, CARD_VERSION } from '../game/runtime/versions.js';

export const DEFAULT_CPU_ID = 'simple';

// beatZIG reads ahead on states re-drawn from what the seat has seen (view.sim). The game does not open that reader for a CPU yet; without it beatZIG would play as lightZIG,
// which is not the CPU that was measured. So it is in the catalog and its code is here, but it is not offered until this is true.
export const LOOKAHEAD_READY = true;

// the order of "lighter": a CPU that is too slow on this device gives way to the next one
export const LIGHTER = Object.freeze({ deepT3: 'beatZIG', beatZIG: 'lightZIG', controlZIG: 'lightZIG', lightZIG: 'simple', simple: null });

// An entry is `learned` (a frozen copy of a CPU learned in SZbattlefield: it has weights, and is offered only under the rules it was learned for) or not. A CPU that is not learned and has `load`
// is a frozen search CPU (deepT3): its code is loaded like a learned CPU's, it has no weights and no rule version to match, and it reads ahead with `needsLookahead`.
const ENTRIES = Object.freeze([
  Object.freeze({
    id: 'simple', name: 'simple', learned: false,
    description: 'ゲームの標準のCPU。決まった優先順で手を選ぶ。'
  }),
  Object.freeze({
    id: 'beatZIG', name: 'beatZIG', learned: true, generation: 3, needsLookahead: true,
    description: '強いCPU。lightZIGと同じモデルに、有力な手を先読みして比べる読みを足す。',
    learnedFor: Object.freeze({ ruleVersion: '2.0-public-staging.20', cardVersion: 'beta0.9.2-cards.16' }),
    // worker: the CPU plays its decisions in a Worker (src/cpu/worker) when the page has one. plan: the planner calls it may make are answered before the decision is sent (worker/oracle.js).
    // simWorlds: how many re-drawn states it is sent (it reads the first two).
    worker: true, plan: 'depth1', simWorlds: 2,
    load: () => import('./zig/beatZIG.mjs'),
    loadLookahead: () => import('./lookahead/index.js')
  }),
  Object.freeze({
    id: 'lightZIG', name: 'lightZIG', learned: true, generation: 3,
    description: '軽くて速いCPU。対戦から学んだ小さな学習済みモデルで、手の数値を見て選ぶ。',
    learnedFor: Object.freeze({ ruleVersion: '2.0-public-staging.20', cardVersion: 'beta0.9.2-cards.16' }),
    worker: true, plan: 'depth1',
    load: () => import('./zig/lightZIG.mjs')
  }),
  // deepZIG (id deepT3, which the saved choice and the match records go by): SZbattlefield's deep CPU with the spec deep?k=2&top=3&own=2&opp=1 (src/cpu/deep, a frozen copy). Not learned: it plays the moves
  // out on re-drawn states (reads=full, the lookahead host opens it with those reads). The name (no generation) and the description are the ones 文豪 set (2026-12-14); the list the player chooses
  // from is src/ui/cpu-choice.js, which is the UI's to change.
  Object.freeze({
    id: 'deepT3', name: 'deepZIG', learned: false, needsLookahead: true,
    description: '相手の番まで先を読んで手を選ぶ、いちばん強いCPU。',
    worker: true, simWorlds: 2,
    load: () => import('./deep/deep.mjs'),
    loadLookahead: () => import('./lookahead/index.js')
  }),
  // controlZIG: the lightZIG form (no reader) learned from the answers of the lookahead playing the control style. The description is a placeholder until 文豪 sets it.
  Object.freeze({
    id: 'controlZIG', name: 'controlZIG', learned: true, generation: 3,
    description: '相手のカードを攻めて減らし、メモリを抑えてじっくり戦う。先は読まない。',
    learnedFor: Object.freeze({ ruleVersion: '2.0-public-staging.20', cardVersion: 'beta0.9.2-cards.16' }),
    worker: true, plan: 'depth1',
    load: () => import('./zig/controlZIG.mjs')
  })
]);

export function catalogEntry(id) {
  return ENTRIES.find(entry => entry.id === id) ?? null;
}

// a learned CPU whose rules are not the game's is not offered (allowStale is for tests and tools only); one that needs the reader is not offered until the game opens it
export function cpuAvailable(entry, { allowStale = false } = {}) {
  if (!entry) return false;
  if (entry.needsLookahead && !LOOKAHEAD_READY) return false;
  if (!entry.learned) return true;
  return allowStale || entry.learnedFor.ruleVersion === RULE_VERSION;
}

export function listCpus() {
  return Object.freeze(ENTRIES.map(entry => Object.freeze({
    id: entry.id, name: entry.name, description: entry.description, learned: entry.learned,
    generation: entry.generation ?? null,
    available: cpuAvailable(entry),
    cardVersionMatches: entry.learned ? entry.learnedFor.cardVersion === CARD_VERSION : true
  })));
}
