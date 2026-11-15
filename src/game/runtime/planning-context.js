import { createRuntimeReferenceLookup } from './references.js';
import { runtimePlanningReads } from './command-bridge.js';
import { runtimeReadIdentityIndex, runtimeReadPhysical } from './read-context.js';
import { committedFor, recordedPlanningView } from './basis.js';

export function createPlanningContext(authority, viewerSeat, readContext = null, allowTutorial = false) {
  const metadata = runtimePlanningReads.metadataData(authority.metadata);
  if (!metadata.seatIds.includes(viewerSeat)) throw new Error('PLANNING_SCOPE_MISMATCH');
  const engine = runtimePlanningReads.engineData(authority.engineState, metadata);
  const playerId = metadata.seatIds[0] === viewerSeat ? 'player' : 'ai';
  const allowed = (engine.mode !== 'tutorial' || allowTutorial) && !engine.hasResult && !engine.busy && engine.active === playerId;
  if (!allowed) return { metadata, revision: authority.revision, engine, playerId, viewerSeat, allowed };
  // an engine state the runtime committed has its index, its cards and its frame (sealed) from when it was made; any other gets them made here
  const known = committedFor(authority.engineState, authority.referenceState);
  const built = known?.index ?? runtimeReadIdentityIndex(authority.engineState, readContext);
  if (!built.ok) throw new Error(built.error.code);
  const cards = known?.physical ?? runtimeReadPhysical(authority.engineState, readContext) ?? runtimePlanningReads.physicalCardMap(authority.engineState);
  const byUid = new Map([...cards.values()].map(card => [card.uid, card]));
  const entries = new Map(built.value.entries.map(entry => [entry.identity.instanceId, entry]));
  const frame = known?.frame ?? { matchId: metadata.matchId, seatIds: metadata.seatIds, cards: built.value.entries.map(entry => ({
    identity: entry.identity, ownerSeat: entry.ownerSeat, controllerSeat: entry.controllerSeat,
    location: entry.location, faceDown: cards.get(entry.identity.instanceId)?.faceDown
  })) };
  const refs = createRuntimeReferenceLookup(authority.referenceState, frame, viewerSeat);
  if (!refs.ok) throw new Error(refs.error.code);
  const views = new Map();
  return {
    metadata, revision: authority.revision, engine, playerId, viewerSeat, state: authority.engineState,
    allowed,
    refFor(card) { return refs.value.find(card.identity ?? byUid.get(card.uid)?.identity); },
    resolve(cardRef) {
      const identity = refs.value.lookup(cardRef);
      return identity ? { card: cards.get(identity.instanceId), entry: entries.get(identity.instanceId) } : null;
    },
    view(name) {
      if (!views.has(name)) {
        const make = () => runtimePlanningReads[`${name}PlanningView`](authority.engineState);
        // the normal view of a committed state is made once for it (not once for each seat and each reader)
        views.set(name, known && name === 'normal' ? recordedPlanningView(known, name, make) : make());
      }
      return views.get(name);
    }
  };
}
