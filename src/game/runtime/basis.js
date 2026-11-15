// What the runtime has worked out about an engine state it will not change again: the engine state of an authority that a transaction
// returned (the next command is applied to a copy of it, and a query only reads it). The record is bound to that engine state object,
// to the reference state object it was committed with and to the revision, and is found only by someone who presents that pair: an
// authority put together anywhere else (a test, a restore, a tutorial setup) has none, and everything is worked out for it as before.
// The record holds, as far as the transaction had them at hand: the identity index of the engine state, its location frame (sealed),
// the cards by instance id, and the seats' views. Nothing here can be claimed by the content of an authority: the table is private to
// this module and only commitAuthority writes it.
import { freezeDeep } from './checked.js';

export { freezeDeep };
const committed = new WeakMap();

function field(value, key) {
  const descriptor = value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key) : undefined;
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
}

// The transaction calls this with the authority it is about to return, after the last change to its engine state. `known`: the index,
// the frame and the cards by instance id of that engine state, if it has them (each is read-only from here on).
export function commitAuthority(authority, known = {}) {
  const engineState = field(authority, 'engineState');
  if (engineState === null || typeof engineState !== 'object') return;
  committed.set(engineState, {
    referenceState: field(authority, 'referenceState'), revision: field(authority, 'revision'), views: new Map(), planning: new Map(),
    index: known.index ?? null, frame: known.frame ?? null, physical: known.physical ?? null
  });
}

// A planning view of the engine state of a record (it does not depend on the seat), made by `make` the first time and frozen: the legal actions and the
// action blocks of both seats read the same one. Only for a state the runtime committed; any other gets its view made for each reader.
export function recordedPlanningView(record, name, make) {
  let view = record.planning.get(name);
  if (view === undefined) { view = freezeDeep(make()); record.planning.set(name, view); }
  return view;
}

// The record of an engine state together with the reference state it was committed with, or null.
export function committedFor(engineState, referenceState) {
  if (engineState === null || typeof engineState !== 'object') return null;
  const record = committed.get(engineState);
  return record && record.referenceState === referenceState ? record : null;
}

export function committedRecord(authority) {
  const record = committedFor(field(authority, 'engineState'), field(authority, 'referenceState'));
  return record && record.revision === field(authority, 'revision') ? record : null;
}
