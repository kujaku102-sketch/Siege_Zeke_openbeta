import test from 'node:test';
import assert from 'node:assert/strict';
import { createNewMatchSessionController } from '../src/adapters/match-session-controller.js';
import { chooseSimpleAiIntent } from '../src/adapters/simple-ai-policy.js';
import { deckToRecipe } from '../src/game/deck-builder.js';

// The two decks are fixed card lists, not recommendDeck(): the recommendation scores card TEXT, so rewording a card (2026-11-12, d0de5c4: the [if:] notation) reshuffled these decks,
// the seed-12 match stopped reaching the Savage choice this test needs, and nothing in the engine had changed. These lists are what the recommendation gave before that rewording.
const RED_CARDS = Object.freeze({"STD-160":1,"STD-097":2,"STD-084":1,"STD-100":2,"STD-101":2,"STD-099":1,"STD-081":1,"STD-087":1,"STD-075":1,"STD-106":2,"STD-082":1,"STD-103":1,"STD-096":1,"STD-076":1,"STD-098":1,"STD-088":1,"STD-105":1,"STD-089":1,"STD-090":1,"STD-080":1,"STD-093":1,"STD-094":1,"STD-095":1,"STD-102":1,"STD-085":1,"STD-083":1});
const YELLOW_CARDS = Object.freeze({"STD-133":2,"STD-160":1,"STD-127":2,"STD-129":2,"STD-128":1,"STD-046":1,"STD-125":2,"STD-130":2,"STD-132":2,"STD-131":2,"STD-049":1,"STD-145":2,"STD-142":2,"STD-141":2,"STD-149":1,"STD-147":1,"STD-138":1,"STD-146":1,"STD-137":1,"STD-126":1,"STD-144":1,"STD-136":2,"STD-134":2,"STD-135":1,"STD-139":1,"STD-140":1,"STD-143":1,"STD-148":1});

for (const answer of ['decline', 'empty-selection']) {
  test(`Security -> Savage choice -> turn handoff accepts ${answer} without reopening Security`, () => {
    const recipe = (userId, cards) => deckToRecipe({ userId, cards });
    const made = createNewMatchSessionController({ sessionGeneration: 1, runtimeConfig: {
      matchId: `security-salvage-${answer}`, seatIds: ['self', 'enemy'], seed: 12,
      ruleVersion: '2.0', cardVersion: 'public', gameOptions: { mode: 'ai',
        playerUserId: 'doors_nt', aiUserId: 'savage_salvage',
        playerDeckRecipe: recipe('doors_nt', RED_CARDS), aiDeckRecipe: recipe('savage_salvage', YELLOW_CARDS) }
    } });
    assert.equal(made.ok, true);
    const session = made.value;
    let securityRevision = null, salvageSeen = false, completed = false;
    try {
      // Ordinary setup and legal commands only; no engine-state fixtures.
      for (let step = 0; step < 24; step++) {
        let port = session.port('self').value, query = port.query().value;
        if (query.requiredInput ? !query.requiredInput.canAnswer : query.status.activeSeat !== 'self') {
          port = session.port('enemy').value; query = port.query().value;
        }
        if (securityRevision !== null && query.status.activeSeat === 'self') {
          assert.equal(query.observation.turnNumber, 3);
          completed = true; break;
        }
        const intent = chooseSimpleAiIntent(query, `step:${step}`, input => port.queryAction(input));
        assert.equal(intent.ok, true, JSON.stringify(intent));
        if (query.requiredInput?.presentationKey === 'security-rest') {
          assert.equal(securityRevision, null, 'Security must not reopen after salvage');
          securityRevision = query.status.revision;
          // The CPU rests one Security on its own, so each path is spelled out here.
          intent.value.action = answer === 'empty-selection' ? { type: 'answerChoice',
            choiceId: query.requiredInput.choiceId, optionIds: [], allocation: [] }
            : { type: 'declineChoice', choiceId: query.requiredInput.choiceId };
        } else if (securityRevision !== null && query.requiredInput?.canAnswer) {
          salvageSeen = true;
        }
        const result = port.submit(intent.value);
        assert.equal(result.ok, true, JSON.stringify(result.error));
        assert.equal(result.value.receipt.status, 'accepted', JSON.stringify(result.value.receipt));
        if (query.status.revision === securityRevision) {
          const next = port.query().value;
          assert.equal(next.requiredInput?.canAnswer, true, 'Later end-of-turn choice is retained');
          assert.notEqual(next.requiredInput?.presentationKey, 'security-rest');
          assert.equal(next.status.revision, securityRevision + 1);
        }
      }
      assert.equal(salvageSeen, true);
      assert.equal(completed, true);
    } finally { session.dispose(); }
  });
}
