import { buildRuntimeIdentityIndex } from './bridge.js';
import { physicalCardMap } from './command/card-target.js';
import { CommandBridgeError } from './command/common.js';

// Private identity of a single synchronous read operation. No payload flag can mint it.
const reads = new WeakMap();

// `known` (the runtime's own code only): what is already worked out for this very engine state, handed over explicitly.
export function createRuntimeReadContext(engineState, known = null) {
  const context = Object.freeze({});
  reads.set(context, { engineState, index: known?.index ?? null, physical: known?.physical ?? null });
  return context;
}

// The cards of the engine state by instance id, made once for the read (null when the context is not this state's, or the state cannot be walked:
// the reader then finds each card where its location says, as it did before this map).
export function runtimeReadPhysical(engineState, context = null) {
  const read = context && reads.get(context);
  if (!read || read.engineState !== engineState) return null;
  if (read.physical === null) read.physical = walkCards(engineState);
  return read.physical;
}

// Every card of the zones (and the cards mounted on them) by instance id, or null when the state cannot be walked.
export function walkCards(engineState) {
  try { return physicalCardMap(engineState); } catch (error) {
    if (error instanceof CommandBridgeError) return null;
    throw error;
  }
}

export function runtimeReadIdentityIndex(engineState, context = null) {
  const read = context && reads.get(context);
  if (!read || read.engineState !== engineState) return buildRuntimeIdentityIndex(engineState);
  if (read.index === null) read.index = buildRuntimeIdentityIndex(engineState);
  return read.index;
}
