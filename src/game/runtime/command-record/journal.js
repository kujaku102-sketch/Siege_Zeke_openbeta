import { canonicalCommand } from './canonical.js';
import { CommandRecordError, copyData, dense, exact, nonempty, ordinary, own, reject, revision, seatList } from './guards.js';

export const JOURNAL_VERSION = 1;
const CONTEXT_KEYS = ['matchId', 'actorSeat'];
const JOURNAL_KEYS = ['schemaVersion', 'matchId', 'seatIds', 'entries'];
const ENTRY_KEYS = ['commandId', 'actorSeat', 'canonicalPayload', 'receipt'];
const RECEIPT_KEYS = ['matchId', 'commandId', 'status', 'revision', 'reasonCode'];
const TERMINAL_KEYS = ['status', 'revision', 'reasonCode'];
const REJECTION_REASONS = ['UNSUPPORTED_ACTION', 'STALE_REVISION', 'ACTION_NOT_ALLOWED', 'REVISION_EXHAUSTED'];

// A journal that recordTerminal made is checked once, when its last entry was added, and frozen: nothing can change it afterwards, so
// the next command does not read it again (the checks stay where a journal comes in from outside: validateCommandJournal, classifyCommand
// and recordTerminal on a journal of any other origin read it in full, as before). The mark is this table, not anything in the journal:
// no content can claim it. Its value is the journal's entries by command id (a command id is in a journal once).
const MADE = new WeakMap();

function freezeAll(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) freezeAll(value[key]);
  }
  return value;
}

export function journalData(input) {
  const journal = exact(input, JOURNAL_KEYS, 'INVALID_JOURNAL');
  if (journal.schemaVersion !== JOURNAL_VERSION || !nonempty(journal.matchId)) reject('INVALID_JOURNAL');
  journal.seatIds = seatList(journal.seatIds, 'INVALID_JOURNAL');
  const entries = dense(journal.entries, 'INVALID_JOURNAL');
  const seen = new Set();
  journal.entries = entries.map(entryValue => {
    const entry = exact(entryValue, ENTRY_KEYS, 'INVALID_JOURNAL');
    if (!nonempty(entry.commandId) || !nonempty(entry.actorSeat) || !journal.seatIds.includes(entry.actorSeat)
      || typeof entry.canonicalPayload !== 'string' || seen.has(entry.commandId)) reject('INVALID_JOURNAL');
    seen.add(entry.commandId);
    let parsed;
    try { parsed = JSON.parse(entry.canonicalPayload); } catch (error) {
      if (error instanceof SyntaxError) reject('INVALID_JOURNAL');
      throw error;
    }
    let canonical;
    try { canonical = canonicalCommand(parsed); } catch (error) {
      if (error instanceof CommandRecordError) reject('INVALID_JOURNAL');
      throw error;
    }
    if (canonical.canonicalPayload !== entry.canonicalPayload || canonical.command.commandId !== entry.commandId
      || canonical.command.actorSeat !== entry.actorSeat || canonical.command.matchId !== journal.matchId) reject('INVALID_JOURNAL');
    const receipt = exact(entry.receipt, RECEIPT_KEYS, 'INVALID_JOURNAL');
    if (receipt.matchId !== journal.matchId || receipt.commandId !== entry.commandId || !revision(receipt.revision)) reject('INVALID_JOURNAL');
    if (receipt.status === 'accepted') {
      if (receipt.reasonCode !== 'ACCEPTED' || canonical.command.expectedRevision === Number.MAX_SAFE_INTEGER
        || receipt.revision !== canonical.command.expectedRevision + 1) reject('INVALID_JOURNAL');
    } else if (receipt.status === 'rejected') {
      if (!REJECTION_REASONS.includes(receipt.reasonCode)) reject('INVALID_JOURNAL');
    } else reject('INVALID_JOURNAL');
    return entry;
  });
  return journal;
}

function authorizationHeader(journal, context, command) {
  const trusted = exact(context, CONTEXT_KEYS, 'NOT_AUTHORIZED');
  if (!nonempty(trusted.matchId) || !nonempty(trusted.actorSeat) || trusted.matchId !== command.matchId
    || trusted.actorSeat !== command.actorSeat) reject('NOT_AUTHORIZED');
  ordinary(journal, 'INVALID_JOURNAL');
  if (own(journal, 'schemaVersion', 'INVALID_JOURNAL') !== JOURNAL_VERSION) reject('INVALID_JOURNAL');
  const matchId = own(journal, 'matchId', 'INVALID_JOURNAL');
  const seatIds = seatList(own(journal, 'seatIds', 'INVALID_JOURNAL'), 'INVALID_JOURNAL');
  if (!nonempty(matchId)) reject('INVALID_JOURNAL');
  if (matchId !== command.matchId || !seatIds.includes(trusted.actorSeat)) reject('NOT_AUTHORIZED');
  return trusted;
}

export function classifyData(journalInput, contextInput, envelopeInput) {
  const canonical = canonicalCommand(envelopeInput);
  authorizationHeader(journalInput, contextInput, canonical.command);
  const made = MADE.get(journalInput) ?? null;
  const journal = made ? journalInput : journalData(journalInput);
  if (journal.matchId !== canonical.command.matchId || !journal.seatIds.includes(canonical.command.actorSeat)) reject('NOT_AUTHORIZED');
  const existing = made ? made.get(canonical.command.commandId) : journal.entries.find(entry => entry.commandId === canonical.command.commandId);
  if (existing) {
    if (existing.actorSeat === canonical.command.actorSeat && existing.canonicalPayload === canonical.canonicalPayload) {
      return { kind: 'retry', receipt: copyData(existing.receipt, 'INVALID_JOURNAL') };
    }
    reject('COMMAND_ID_COLLISION');
  }
  return { kind: 'new', journal, made, command: canonical.command, canonicalPayload: canonical.canonicalPayload };
}

// The journal with one more entry at its end. A journal of this module's own making is extended by that one entry; any other is copied
// (it was read in full by classifyData) and extended. The result is frozen and known.
export function appendEntry(classified, receipt) {
  const entry = {
    commandId: classified.command.commandId,
    actorSeat: classified.command.actorSeat,
    canonicalPayload: classified.canonicalPayload,
    receipt
  };
  let next; let byId;
  if (classified.made) {
    const { journal } = classified;
    next = { schemaVersion: journal.schemaVersion, matchId: journal.matchId, seatIds: journal.seatIds, entries: [...journal.entries, entry] };
    byId = new Map(classified.made);
  } else {
    next = copyData(classified.journal, 'INVALID_JOURNAL');
    next.entries.push(entry);
    byId = new Map(next.entries.map(item => [item.commandId, item]));
  }
  byId.set(entry.commandId, entry);
  freezeAll(next);
  MADE.set(next, byId);
  return next;
}

// The deep copy validateCommandJournal returns: a journal made here is already checked, so it is only copied.
export function copyJournal(input) {
  return MADE.has(input) ? copyData(input, 'INVALID_JOURNAL') : copyData(journalData(input), 'INVALID_JOURNAL');
}

export function terminalData(input, command, matchId) {
  const terminal = exact(copyData(input, 'INVALID_TERMINAL'), TERMINAL_KEYS, 'INVALID_TERMINAL');
  if (!revision(terminal.revision) || !nonempty(terminal.status) || !nonempty(terminal.reasonCode)) reject('INVALID_TERMINAL');
  if (terminal.status === 'accepted') {
    if (terminal.reasonCode !== 'ACCEPTED') reject('INVALID_TERMINAL');
    if (command.expectedRevision === Number.MAX_SAFE_INTEGER) reject('REVISION_EXHAUSTED');
    if (terminal.revision !== command.expectedRevision + 1) reject('INVALID_TERMINAL');
  } else if (terminal.status === 'rejected') {
    if (!REJECTION_REASONS.includes(terminal.reasonCode)) reject('INVALID_TERMINAL');
  } else reject('INVALID_TERMINAL');
  return { matchId, commandId: command.commandId, ...terminal };
}
