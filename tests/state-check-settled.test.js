// The rulebook's state check (5.1) is always on: after any command, a face-up Ob whose current STR is 0 or less is gone, and a window that waits for a card of the areas
// never names a card that is not in them. Matches are played by a seeded random driver (every legal move, then the simple CPU's answers for windows), so boards are reached that
// the simple CPU's own order of moves never reaches; nothing here names a card. The decks and seeds are only picked from the matches that broke this before the state check ran at
// the end of an action that is not an effect (a redeploy that leaves a mounted code behind, for example).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNewMatchSessionController } from '../src/adapters/match-session-controller.js';
import { chooseSimpleAiIntent, forgetSimpleAiMemory } from '../src/adapters/simple-ai-policy.js';
import { cardCurrentStr } from '../src/game/core/stats.js';
import { isObCard } from '../src/game/card-types.js';

const MATCHES = [
  ['start-red', 'start-red', 3], ['start-green', 'start-blue', 5], ['start-green', 'start-green', 2],
  ['start-black', 'start-red', 3], ['start-purple', 'start-yellow', 1]
];
const DECKS = ['start-red', 'start-yellow', 'start-purple', 'start-blue', 'start-black', 'start-green', 'start-orange'];

function randomDriver(seed) {
  let state = seed;
  const rnd = () => { state = (state * 1103515245 + 12345) & 0x7fffffff; return state / 0x7fffffff; };
  return function intent(query, commandId, queryAction) {
    const revision = query.status.revision;
    const kindOf = (entry) => (entry.kind === 'fixed' ? entry.action?.type : entry.actionType);
    const entries = query.legalActions.filter((entry) => kindOf(entry) !== 'endTurn');
    const pool = entries.length > 0 && rnd() < 0.93 ? entries : query.legalActions;
    for (let tries = 0; tries < 12; tries += 1) {
      const entry = pool[Math.floor(rnd() * pool.length)];
      if (!entry) break;
      if (entry.kind === 'fixed') return { ok: true, value: { commandId, expectedRevision: revision, action: structuredClone(entry.action) } };
      if (entry.kind !== 'intent') continue;
      const selections = [];
      for (let stage = 0; stage < 6; stage += 1) {
        const planned = queryAction({ expectedRevision: revision, actionId: entry.actionId, selections });
        if (!planned.ok) break;
        if (planned.value.completion) return { ok: true, value: { commandId, expectedRevision: revision, action: planned.value.completion.action } };
        const request = planned.value.selectionRequests[0];
        if (!request) break;
        const limits = request.constraints ?? {};
        const options = request.options ?? [];
        if (options.length < (limits.minimum ?? 1)) break;
        const count = Math.max(limits.minimum ?? 1, Math.min(limits.maximum ?? 1, options.length));
        const ids = [...options].sort(() => rnd() - 0.5).slice(0, count).map((option) => option.optionId);
        selections.push({ requestId: request.requestId, optionIds: ids, allocation: [] });
      }
    }
    return chooseSimpleAiIntent(query, commandId, queryAction);
  };
}

test('after every accepted command no face-up Ob of the areas is left at STR 0 or less, and no area window names a card that left the areas', () => {
  const violations = [];
  let commands = 0;
  for (const [deckA, deckB, seed] of MATCHES) {
    forgetSimpleAiMemory();
    const label = `${deckA}/${deckB}/${seed}`;
    const made = createNewMatchSessionController({ sessionGeneration: 1, runtimeConfig: {
      matchId: `settled-${label}`, seatIds: ['player', 'ai'], seed, ruleVersion: '2.0', cardVersion: 'public',
      gameOptions: { mode: 'ai', playerDeckId: deckA, aiDeckId: deckB, playerUserId: 'doors_zx', aiUserId: 'doors_zx', openingProtocol: 'v2.4' }
    } });
    assert.equal(made.ok, true, JSON.stringify(made));
    const session = made.value;
    const driver = randomDriver(1000 + DECKS.indexOf(deckA) * 100 + DECKS.indexOf(deckB) * 10 + seed);
    const engineState = () => { let taken; session.lookahead('player').value({ open: (input) => { taken = input; return null; } }); return taken.authority.engineState; };
    let serial = 0;
    for (let step = 0; step < 2500; step += 1) {
      let seat = 'player';
      let port = session.port(seat).value;
      let query = port.query().value;
      if (query.status.finished) break;
      if (query.requiredInput ? !query.requiredInput.canAnswer : query.status.activeSeat !== 'player') { seat = 'ai'; port = session.port(seat).value; query = port.query().value; }
      const commandId = `s:${seat}:${++serial}`;
      const intent = query.requiredInput === null ? driver(query, commandId, (input) => port.queryAction(input)) : chooseSimpleAiIntent(query, commandId, (input) => port.queryAction(input));
      assert.equal(intent.ok, true, `${label} step ${step}: no intent`);
      const receipt = port.submit(intent.value);
      // endTurn is listed as legal while a "must attack with every Ob that can" effect holds the turn; the engine refuses it until they have attacked, and the match goes on
      if (!(receipt.ok && receipt.value?.receipt?.status === 'accepted')) { assert.equal(intent.value.action.type, 'endTurn', `${label} step ${step}: ${JSON.stringify(receipt).slice(0, 200)}`); continue; }
      commands += 1;
      const state = engineState();
      if (!(state.pending || state.prompt)) {
        for (const [playerId, player] of Object.entries(state.players)) for (const card of [...player.front, ...player.back]) {
          if (isObCard(card) && !card.faceDown && cardCurrentStr(state, playerId, card) <= 0) violations.push(`${label} step ${step} ${intent.value.action.type}: ${card.id} at STR ${cardCurrentStr(state, playerId, card)}`);
        }
      }
      const selector = state.pending?.type === 'selection' ? state.pending.request?.continuation?.selector : null;
      if (selector?.zones?.includes('area')) {
        for (const uid of state.pending.validTargets ?? state.pending.request?.candidates ?? []) {
          const inArea = Object.values(state.players).some((player) => [...player.front, ...player.back].some((card) => card.uid === uid || (card.mounted ?? []).some((mounted) => mounted.uid === uid)));
          if (!inArea) violations.push(`${label} step ${step}: the window names ${uid}, which is not in the areas`);
        }
      }
    }
  }
  assert.ok(commands > 300, `the matches were played (${commands} commands)`);
  assert.deepEqual(violations, []);
});
