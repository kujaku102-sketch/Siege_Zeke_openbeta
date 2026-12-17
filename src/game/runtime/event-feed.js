import { projectAuthorityView } from './projection.js';
import { committedRecord } from './basis.js';
import { runtimePlanningReads } from './command-bridge.js';
import { buildRequiredInput } from './required-input.js';
import { runtimeReadIdentityIndex } from './read-context.js';

// This is an output projector, not a second rules engine. Never copy an engine
// event wholesale: its UID, target, continuation and private payload are local.
// The cards of an authority by instance id: from when the runtime committed it, or worked out now.
const physicalCards = authority => committedRecord(authority)?.physical ?? runtimePlanningReads.physicalCardMap(authority.engineState);

function publicCards(authority, viewerSeat) {
  // read only here, and what an event keeps of it (a location) is copied below
  const view = projectAuthorityView(authority, { matchId: authority.metadata.matchId, viewerSeat }, null, { shared: true });
  if (!view.ok) throw new Error(view.error.code);
  const byRef = new Map();
  const visit = card => {
    byRef.set(card.cardRef, card);
    if (!card.faceDown) card.mounted.forEach(visit);
  };
  for (const seat of view.value.seats) {
    for (const zone of ['front', 'back', 'registry', 'trash', 'ban']) seat[zone].cards.forEach(visit);
    seat.hand.cards?.forEach(visit);
  }
  const physical = physicalCards(authority);
  const referenceEntries = new Map(authority.referenceState.entries
    .filter(item => item.viewerSeat === viewerSeat).map(item => [item.identity.instanceId, item.cardRef]));
  const byUid = new Map();
  // Reference storage is deliberately read only inside the runtime boundary.
  for (const [instanceId, physicalCard] of physical) {
    const ref = referenceEntries.get(instanceId);
    const card = byRef.get(ref);
    if (card) byUid.set(physicalCard.uid, card);
  }
  return { view: view.value, byUid };
}

// A card that is in the middle of its own resolution (a spell between the hand and the trash, a response being resolved...) is in no zone: the identity
// index of the state gives it the location kind 'inflight'. The instance ids of such cards in an authority.
function inflightInstances(authority) {
  const index = committedRecord(authority)?.index ?? runtimeReadIdentityIndex(authority.engineState);
  if (!index?.ok) return new Set();
  return new Set(index.value.entries.filter(entry => entry.location.kind === 'inflight').map(entry => entry.identity.instanceId));
}

// The actions that execute a card from the hand onto the board.
const EXECUTING_ACTIONS = new Set(['executeCard', 'executeLayered', 'mountCard']);

function cardSummary(card) {
  if (!card) return null;
  return card.faceDown ? { kind: 'card', cardRef: card.cardRef, faceDown: true }
    : { kind: 'card', cardRef: card.cardRef, faceDown: false,
      definitionId: card.definition.id, name: card.definition.name };
}

export function projectRuntimeEventBatch(before, after, command, receipt, viewerSeat) {
  const first = publicCards(before, viewerSeat);
  const last = publicCards(after, viewerSeat);
  const seat = id => id === 'player' ? after.metadata.seatIds[0]
    : id === 'ai' ? after.metadata.seatIds[1] : null;
  const known = uid => last.byUid.get(uid) ?? first.byUid.get(uid);
  const subject = uid => cardSummary(known(uid));
  const sourceRef = command.action.cardRef ?? command.action.attackerRef;
  const sourceIdentity = before.referenceState.entries.find(entry => entry.viewerSeat === command.actorSeat
    && entry.cardRef === sourceRef)?.identity.instanceId;
  const sourceUid = sourceIdentity
    ? physicalCards(before).get(sourceIdentity)?.uid : null;
  const actionSource = sourceUid ? known(sourceUid) : null;
  const events = [];
  let threadTag = {};
  // A command that ends a turn and starts the next (the turn-end confirmation) holds rows of both turns: what happened before the next
  // turn started is the ending turn's (its number is the one the command began in), the rest is the new turn's.
  const turnBefore = first.view.turnNumber;
  // A new thread opens right before its first own row, after whatever set it off.
  let announceThread = null;
  const openThread = () => {
    const announce = announceThread;
    announceThread = null;
    announce?.();
  };
  const emit = (type, fields = {}) => {
    if (threadTag.threadItemId) openThread();
    events.push({
      eventId: `event:${receipt.revision}:${receipt.commandId}:${events.length}`,
      type, revision: receipt.revision, commandId: receipt.commandId,
      turnNumber: last.view.turnNumber, actorSeat: command.actorSeat, ...threadTag, ...fields
    });
  };
  // The rows of what happened inside the command (the engine's own events, and the moves and stat changes found by comparing the two states) are put in the order
  // it happened: an engine event has its place in the command (its position among the fresh events), and a move the engine reports by an event of its own
  // (a draw, a card sent to the trash...) comes right after that event. A move with no such event (the card executed, the layers it took) is the command's own step and goes
  // first. Where two rows have the same place, their order is the order they were found in.
  const deferred = [];
  const defer = (place, type, fields = {}) => { deferred.push({ place, order: deferred.length, tag: threadTag, type, fields }); };
  let turnStartPlace = null, turnChanged = false;
  const flushDeferred = () => {
    // A change of a card's stat that comes of a layer put under it or taken from it follows that move.
    for (const row of deferred) {
      if (row.type !== 'stat_changed' || !row.fields.target?.cardRef) continue;
      for (const move of deferred) if (move.type === 'card_moved' && (move.fields.to?.hostRef === row.fields.target.cardRef
        || move.fields.from?.hostRef === row.fields.target.cardRef)) row.place = Math.max(row.place, move.place + 0.01);
    }
    for (const row of deferred.sort((x, y) => x.place - y.place || x.order - y.order)) {
      threadTag = row.tag;
      // rows of an event carry the turn of the event; the rows found by comparing states before the new turn started are the old turn's
      emit(row.type, turnChanged && row.fields.turnNumber === undefined && row.place < turnStartPlace ? { ...row.fields, turnNumber: turnBefore } : row.fields);
    }
    deferred.length = 0;
  };
  // A trigger thread resolves simultaneous triggers one by one. Engine trigger ids stay
  // inside; readers get the item's place in its thread.
  const threadBefore = before.engineState.triggerThread, threadAfter = after.engineState.triggerThread;
  const threadOpenBefore = threadBefore?.status === 'resolving';
  const threadItemRef = (threadId, itemId) => {
    const thread = [threadAfter, threadBefore].find(value => value?.id === threadId);
    const index = thread?.items?.findIndex(item => item.id === itemId) ?? -1;
    return index < 0 ? null : `${threadId}:${index}`;
  };
  // Rows a command derives by diffing belong to the one item it moved along; when it also
  // started the next item, the one that was already open owns them.
  const sameThread = Boolean(threadAfter?.items) && threadBefore?.id === threadAfter.id;
  const statusBefore = item => sameThread ? threadBefore.items.find(entry => entry.id === item.id)?.status : 'pending';
  const open = status => ['resolving', 'awaiting-selection'].includes(status);
  const touched = (threadAfter?.items ?? []).filter(item => open(item.status) || item.status !== statusBefore(item));
  const carried = touched.filter(item => open(statusBefore(item)));
  const owner = touched.length === 1 ? touched[0] : carried.length === 1 ? carried[0] : null;
  const commandItem = owner ? { threadId: threadAfter.id, threadItemId: threadItemRef(threadAfter.id, owner.id) } : {};
  // Opponent installing a private hand card does not disclose its identity.
  threadTag = sameThread && threadOpenBefore ? commandItem : {};
  // Whether the other user kept or redrew is not public, so they only learn that a decision was made.
  const fresh = (after.engineState.events ?? []).filter(event => {
    const serial = Number(String(event.id).replace(/^EV-/, ''));
    return Number.isSafeInteger(serial) && serial > (before.engineState.triggerSerial ?? 0);
  });
  const opening = ['openingMulligan', 'keepOpeningHand'].includes(command.action.type) && viewerSeat !== command.actorSeat;
  const turnEnds = fresh.some(event => event.type === 'turn_ended') && turnBefore !== last.view.turnNumber;
  emit('action_committed', { actionType: opening ? 'openingDecision' : command.action.type,
    source: cardSummary(actionSource), ...(turnEnds ? { turnNumber: turnBefore } : {}) });
  threadTag = {};
  if (threadAfter?.items && (threadAfter.id !== threadBefore?.id || !threadBefore?.items)) announceThread = () => {
    const tag = threadTag;
    threadTag = {};
    if (threadOpenBefore) emit('thread_resolved', { threadId: threadBefore.id });
    emit('thread_started', { threadId: threadAfter.id, items: threadAfter.items.map(item => ({
      threadItemId: threadItemRef(threadAfter.id, item.id), controllerSeat: seat(item.controllerId),
      card: subject(item.trigger?.source?.card?.uid), timing: item.eventType ?? null })) });
    threadTag = tag;
  };
  turnChanged = turnEnds;
  // The new turn's own row comes right after the turn's end (the engine raises its event after the turn-start draw and effects).
  const endedAt = fresh.findIndex(event => event.type === 'turn_ended');
  const startedAt = fresh.findIndex(event => event.type === 'turn_started');
  if (startedAt >= 0) turnStartPlace = endedAt >= 0 ? endedAt + 0.25 : startedAt;
  const turnSeat = startedAt >= 0 ? seat(fresh[startedAt].playerId) : null;
  for (const [place, event] of fresh.entries()) {
    const itemRef = event.threadItemId ? threadItemRef(event.threadId, event.threadItemId) : null;
    threadTag = itemRef ? { threadId: event.threadId, threadItemId: itemRef } : {};
    const actorSeat = seat(event.playerId) ?? command.actorSeat;
    const turnNumber = event.turnNumber ?? last.view.turnNumber;
    const card = subject(event.cardUid);
    if (event.type === 'turn_started') defer(turnStartPlace, 'turn_started', { actorSeat, turnNumber });
    else if (event.type === 'attack_declared') {
      const target = subject(event.targetUid) ?? (['player-fortress', 'ai-fortress'].includes(event.targetUid)
        ? { kind: 'user', seatId: after.metadata.seatIds.find(id => id !== actorSeat) } : null);
      if (card) defer(place, 'attack_declared', { actorSeat, turnNumber, source: card, target });
    } else if (event.type === 'combat_resolved' && card) {
      defer(place, 'combat_resolved', { actorSeat, turnNumber, source: card, target: subject(event.targetUid),
        damage: event.damage, counterDamage: event.counterDamage,
        sourceStrBefore: event.sourceStrBefore, sourceStrAfter: event.sourceStrAfter,
        targetStrBefore: event.targetStrBefore, targetStrAfter: event.targetStrAfter });
    } else if (event.type === 'card_damaged' && card) {
      defer(place, 'card_damaged', { actorSeat: seat(event.sourcePlayerId) ?? command.actorSeat,
        turnNumber, source: subject(event.sourceUid),
        target: card, amount: event.amount, before: event.strBefore, after: event.strAfter });
    } else if (event.type === 'user_damaged') {
      defer(place, 'user_damaged', { actorSeat: seat(event.sourcePlayerId) ?? command.actorSeat,
        turnNumber, source: subject(event.sourceUid),
        target: { kind: 'user', seatId: actorSeat }, amount: event.amount,
        before: event.strBefore, after: event.strAfter });
    } else if (event.type === 'card_destroyed' && card) {
      defer(place, 'card_destroyed', { actorSeat, turnNumber, target: card });
    } else if (event.type === 'user_ability_feedback') {
      const projectTarget = target => {
        if (!target) return null;
        const seatId = seat(target.playerId);
        if (!seatId) return null;
        if (target.kind === 'card_stat') {
          const summary = subject(target.cardUid);
          return summary && !summary.faceDown ? { ...summary, seatId, metric: target.metric } : null;
        }
        if (target.kind === 'player_stat') return { kind: target.kind, seatId, metric: target.metric };
        if (target.kind === 'zone_count') return { kind: target.kind, seatId, zone: target.zone };
        if (target.kind === 'status') return { kind: target.kind, seatId, status: target.status };
        return null;
      };
      const steps = (event.steps ?? []).flatMap(step => {
        if (step.kind === 'transfer') {
          const from = projectTarget(step.from), to = projectTarget(step.to);
          return from && to ? [{ kind: step.kind, from, to, count: step.count }] : [];
        }
        const target = projectTarget(step.target);
        return target ? [{ kind: step.kind, target, before: step.before, after: step.after,
          ...(step.kind === 'multiply' ? { factor: step.factor } : {}) }] : [];
      });
      // the log row names the ability, so the name goes with the event (the rows module has no data behind it)
      const ownerUser = after.engineState.players?.[event.ownerPlayerId]?.user;
      const abilityName = ownerUser?.abilityKey === event.abilityKey && typeof ownerUser.abilityName === 'string' ? ownerUser.abilityName : null;
      if (steps.length) defer(place, 'user_ability_feedback', {
        actorSeat: seat(event.ownerPlayerId), affectedSeat: seat(event.affectedPlayerId),
        abilityKey: event.abilityKey, ...(abilityName ? { abilityName } : {}), branch: event.branch, steps
      });
    } else if (event.type === 'user_recovered') {
      defer(place, 'user_recovered', { actorSeat: seat(event.sourcePlayerId) ?? command.actorSeat,
        turnNumber, source: subject(event.sourceUid),
        target: { kind: 'user', seatId: actorSeat }, amount: event.amount,
        before: event.strBefore, after: event.strAfter });
    } else if (event.type === 'incident_triggered') {
      // the engine draws first, then raises the incident: the incident row goes ahead of the draw it brings
      defer(fresh[place - 1]?.type === 'card_drawn' && fresh[place - 1].playerId === event.drawerId ? place - 0.75 : place, 'incident_triggered', { actorSeat, turnNumber,
        target: { kind: 'user', seatId: actorSeat }, drawerSeat: seat(event.drawerId), threshold: event.threshold,
        before: event.strBefore, after: event.strAfter });
    } else if (event.type === 'security_rested' && card) {
      defer(place, 'security_rested', { actorSeat, turnNumber, target: card });
    }
  }
  // where a card's move belongs among the rows: right after the last engine event that moved it (not card_placed: the engine raises that one after the login of the card has resolved)
  const moveEvents = new Set(['card_drawn', 'card_moved', 'card_destroyed', 'card_effect_placed', 'card_generated', 'registry_left']);
  const movedAt = new Map();
  for (const [place, event] of fresh.entries()) {
    if (!moveEvents.has(event.type)) continue;
    for (const uid of [event.cardUid, ...(event.cardUids ?? [])]) if (typeof uid === 'string') movedAt.set(uid, place);
  }
  const placeOfMove = uid => movedAt.has(uid) ? movedAt.get(uid) + 0.5 : -0.5;
  // The draw of the turn start has no event of its own (it is not a card_drawn, which would set off draw triggers): a card that comes into the hand
  // of the user whose turn starts, with no event moving it, is that draw and follows the turn's row.
  const placeOfNewHandCard = (uid, card) => !movedAt.has(uid) && turnStartPlace !== null && card.location?.zone === 'hand' && card.location.seatId === turnSeat
    ? turnStartPlace + 0.1 : placeOfMove(uid);
  // the STR change a damage row of this command already shows (the strBefore/strAfter of its events, in order): the same change is not a row of its own
  const strChains = new Map();
  for (const row of deferred) {
    const pairs = row.type === 'card_damaged' ? [[row.fields.target, row.fields.before, row.fields.after]]
      : row.type === 'combat_resolved' ? [[row.fields.target, row.fields.targetStrBefore, row.fields.targetStrAfter], [row.fields.source, row.fields.sourceStrBefore, row.fields.sourceStrAfter]] : [];
    for (const [card, from, to] of pairs) if (card?.cardRef && Number.isFinite(from) && Number.isFinite(to)) strChains.set(card.cardRef, [...(strChains.get(card.cardRef) ?? []), [from, to]]);
  }
  const strExplained = (cardRef, from, to) => {
    const chain = strChains.get(cardRef);
    return Boolean(chain) && chain[0][0] === from && chain.at(-1)[1] === to && chain.every((link, index) => index === 0 || chain[index - 1][1] === link[0]);
  };
  threadTag = commandItem;
  // The command that executed a card: a card that is executed from the hand may wait for a choice (the extra cost, for one) before it is placed, and
  // the placement is then a later command's move. The move that publishes the executed card (from the hand to the board, face up) tells which command
  // executed it (executedBy), so a row of that command that could not name the card (it was still hidden in the hand) can be told from the move.
  // Only the card's own move carries it, and only once it is public: nothing is added to a row from before.
  const instanceOfUid = new Map([...physicalCards(after), ...physicalCards(before)].map(([instanceId, card]) => [card.uid, instanceId]));
  const refInstance = (referenceState, seatId, cardRef) => referenceState.entries.find(entry => entry.viewerSeat === seatId && entry.cardRef === cardRef)?.identity.instanceId;
  const executorOf = uid => {
    const instanceId = instanceOfUid.get(uid);
    if (!instanceId) return null;
    if (EXECUTING_ACTIONS.has(command.action.type) && refInstance(before.referenceState, command.actorSeat, command.action.cardRef) === instanceId) return receipt.commandId;
    const entries = before.journal?.entries ?? [];
    for (let index = entries.length - 1; index >= 0 && index >= entries.length - 60; index -= 1) {
      const entry = entries[index];
      if (entry.receipt?.status !== 'accepted') continue;
      let action;
      try { action = JSON.parse(entry.canonicalPayload)?.action; } catch { continue; }
      if (EXECUTING_ACTIONS.has(action?.type) && refInstance(before.referenceState, entry.actorSeat, action.cardRef) === instanceId) return entry.commandId;
    }
    return null;
  };
  const executedBy = (uid, card, from) => {
    if (card.faceDown || card.location?.kind !== 'board' || !['unobserved', 'zone'].includes(from?.kind) || from.kind === 'zone' && from.zone !== 'hand') return {};
    const id = executorOf(uid);
    return id ? { executedBy: id } : {};
  };
  const inflightAfter = inflightInstances(after);
  // A card that comes into view from a hidden hand is still known to come from that hand:
  // the hand's public count drops by one. Only the counts are read, never the hand itself.
  const handLeft = new Map(first.view.seats.map(item => [item.seatId,
    item.hand.count - (last.view.seats.find(other => other.seatId === item.seatId)?.hand.count ?? item.hand.count)]));
  const hiddenOrigin = card => {
    const seatId = card.location?.seatId;
    if (!(handLeft.get(seatId) > 0)) return { kind: 'unobserved' };
    handLeft.set(seatId, handLeft.get(seatId) - 1);
    return { kind: 'zone', seatId, zone: 'hand' };
  };
  for (const [uid, card] of last.byUid) {
    const previous = first.byUid.get(uid);
    if (!previous) {
      const from = card.location?.zone === 'hand' ? { kind: 'unobserved' } : hiddenOrigin(card);
      defer(placeOfNewHandCard(uid, card), 'card_moved', { source: null, target: cardSummary(card),
        from, to: structuredClone(card.location), ...executedBy(uid, card, from) });
      continue;
    }
    if (JSON.stringify(previous.location) !== JSON.stringify(card.location)) {
      defer(placeOfNewHandCard(uid, card), 'card_moved', { source: cardSummary(previous), target: cardSummary(card),
        from: structuredClone(previous.location), to: structuredClone(card.location), ...executedBy(uid, card, previous.location) });
    }
    if (card.faceDown || previous.faceDown) continue;
    for (const metric of ['currentAtk', 'currentStr', 'currentCost']) {
      if (card.computed[metric] !== previous.computed[metric] && !(metric === 'currentStr' && strExplained(card.cardRef, previous.computed[metric], card.computed[metric]))) defer(placeOfMove(uid), 'stat_changed', {
        target: cardSummary(card), metric, before: previous.computed[metric], after: card.computed[metric]
      });
    }
  }
  for (const [uid, previous] of first.byUid) {
    // A card in the middle of its own resolution (the spell being resolved) is not in a hidden zone: it is not shown as having gone there.
    if (!last.byUid.has(uid) && !inflightAfter.has(instanceOfUid.get(uid))) defer(placeOfMove(uid), 'card_moved', { source: cardSummary(previous), target: null,
      from: structuredClone(previous.location), to: { kind: 'unobserved' } });
  }
  flushDeferred();
  openThread();
  const oldChoice = buildRequiredInput(before, viewerSeat);
  const newChoice = buildRequiredInput(after, viewerSeat);
  if (!oldChoice.ok || !newChoice.ok) throw new Error('EVENT_REQUIRED_INPUT_UNAVAILABLE');
  if (oldChoice.value?.choiceId !== newChoice.value?.choiceId) {
    if (oldChoice.value) emit('choice_resolved', { actorSeat: oldChoice.value.actorSeat,
      choiceId: oldChoice.value.choiceId });
    if (newChoice.value) emit('choice_required', { actorSeat: newChoice.value.actorSeat,
      choiceId: newChoice.value.choiceId });
  }
  threadTag = {};
  if (threadAfter?.items && threadAfter.status === 'resolved'
    && (threadAfter.id !== threadBefore?.id || threadBefore?.status !== 'resolved')) {
    emit('thread_resolved', { threadId: threadAfter.id });
  }
  const outcome = () => after.engineState.victory.lockedOutcome === 'draw' ? { kind: 'draw' }
    : { kind: 'win', winnerSeat: seat(after.engineState.victory.lockedOutcome) };
  // Present only when the game ended by a forfeit: 'concede' (a user's) or 'disconnect' (the server's judgement). A result by the rules has none.
  const reason = () => after.engineState.victory.finishReason ? { reason: after.engineState.victory.finishReason } : {};
  // A forfeit locks and finishes at once: that is one event, result_finished, not a lock with declared effects left to resolve.
  if (!before.engineState.victory?.lockedOutcome && after.engineState.victory?.lockedOutcome && !after.engineState.victory.finishReason
    && !after.engineState.victory.finished) {
    emit('result_locked', { outcome: outcome() });
  }
  if (!before.engineState.victory?.finished && after.engineState.victory?.finished) {
    emit('result_finished', { outcome: outcome(), ...reason() });
  }
  return events;
}
