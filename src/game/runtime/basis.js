// What the runtime has worked out about an engine state it will not change again: the engine state of an authority that a transaction
// returned (the next command is applied to a copy of it, and a query only reads it). The record is bound to that engine state object,
// to the reference state object and to the revision it was made for, and is found only for an authority that has all three: an
// authority put together anywhere else (a test, a restore, a tutorial setup) has none, and everything is worked out for it as before.
// Nothing here can be claimed by the content of an authority: the table is private to this module and only commitAuthority writes it.
const committed = new WeakMap();

function field(value, key) {
  const descriptor = value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key) : undefined;
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
}

// The transaction calls this with the authority it is about to return, after the last change to its engine state.
export function commitAuthority(authority) {
  const engineState = field(authority, 'engineState');
  if (engineState === null || typeof engineState !== 'object') return;
  committed.set(engineState, { referenceState: field(authority, 'referenceState'), revision: field(authority, 'revision'), views: new Map() });
}

export function committedRecord(authority) {
  const engineState = field(authority, 'engineState');
  if (engineState === null || typeof engineState !== 'object') return null;
  const record = committed.get(engineState);
  if (!record || record.referenceState !== field(authority, 'referenceState') || record.revision !== field(authority, 'revision')) return null;
  return record;
}

export function freezeDeep(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) freezeDeep(value[key]);
  }
  return value;
}
