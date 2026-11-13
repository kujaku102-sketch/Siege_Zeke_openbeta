// Data the runtime made itself, froze, and so knows to be as checked as it was when it made it. A reader of the references (the frame of where each card is,
// the state of which seat holds which reference) that is given one of these does not read it in full again. The table is private to this module: the mark is
// not anything in the data, so no content can claim it, and a frozen object cannot be changed afterwards. Whatever comes in from outside (a test, a save, a
// network message, a plain copy) is not in the table and is read in full, as it always was.
const sealed = new WeakMap();

export function freezeDeep(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) freezeDeep(value[key]);
  }
  return value;
}

export function seal(kind, value) {
  freezeDeep(value);
  sealed.set(value, kind);
  return value;
}

export function isSealed(kind, value) {
  return value !== null && typeof value === 'object' && sealed.get(value) === kind;
}
