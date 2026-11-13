import { CARD_LIBRARY } from '../../../data/cards.js';
import { MISSING, STATE, dense, finite, own, reject, text } from './guards.js';
import { resolvePhysical } from './physical-frame.js';

// the printed card, as everyone may see it (a card shown to the other side by an effect is shown by this)
export function definition(id) {
  if (typeof id !== 'string' || !Object.hasOwn(CARD_LIBRARY, id)) reject(STATE);
  const source = CARD_LIBRARY[id];
  const result = { id };
  for (const key of ['name', 'category', 'text']) result[key] = text(own(source, key));
  const printed = own(source, 'printedCategory', true);
  if (printed !== MISSING && printed !== null) result.printedCategory = text(printed);
  else result.printedCategory = result.category;
  const color = own(source, 'color', true);
  result.color = color === MISSING || color === null ? null : text(color);
  for (const key of ['cost', 'atk', 'str']) {
    const value = own(source, key, true);
    result[key] = value === MISSING || value === null ? null : finite(value);
  }
  const classes = own(source, 'classes', true);
  result.classes = classes === MISSING ? [] : dense(classes).map(text);
  return result;
}

export function publicDynamics(dynamicsById, entry) {
  const value = dynamicsById.get(entry.identity.instanceId);
  if (!value) reject(STATE);
  const status = {
    sleep: value.state.sleep, summoningSick: value.state.summoningSick,
    damage: value.state.damage, protect: value.state.protect,
    backup: value.state.backup, load: value.state.load,
    counters: structuredClone(value.state.counters), residentActive: value.state.residentActive
  };
  const badges = value.computed.keywords.filter(item => item.enabled)
    .map(item => ({ name: item.name, value: item.name === 'PROTECT' && status.protect > 0 ? status.protect : null }));
  if (status.backup > 0) badges.push({ name: 'BACKUP', value: status.backup });
  if (status.load > 0) badges.push({ name: 'LOAD', value: status.load });
  return {
    status,
    computed: {
      currentCost: value.computed.executionCost,
      printedCost: value.definition.cost,
      costTrend: Math.sign(value.computed.executionCost - Number(value.definition.cost ?? 0)),
      currentAtk: value.computed.atk,
      maxStr: value.computed.maxStr,
      currentStr: value.computed.currentStr,
      badges, components: structuredClone(value.computed.components)
    }
  };
}

function copyPublicLocation(entry, refForIdentity) {
  const location = entry.location;
  if (location.kind === 'board') return { kind: 'board', seatId: location.seatId, zone: location.zone, position: location.position };
  if (location.kind === 'zone') return { kind: 'zone', seatId: location.seatId, zone: location.zone };
  if (location.kind === 'mounted') {
    const hostRef = refForIdentity(location.host.instanceId);
    return { kind: 'mounted', hostRef, role: location.role };
  }
  reject(STATE);
}

// What cardValue asks of a frame for every card, made once per frame: the cards by instance id, and the cards mounted on each host in order.
const FRAME_INDEXES = new WeakMap();
function frameIndex(frame) {
  let index = FRAME_INDEXES.get(frame);
  if (index) return index;
  const entryMap = new Map(frame.cards.map(item => [item.identity.instanceId, item]));
  const mountedOn = new Map();
  for (const item of frame.cards) {
    if (item.location.kind !== 'mounted') continue;
    const host = item.location.host.instanceId;
    if (!mountedOn.has(host)) mountedOn.set(host, []);
    mountedOn.get(host).push(item);
  }
  for (const list of mountedOn.values()) list.sort((a, b) => a.location.order - b.location.order);
  FRAME_INDEXES.set(frame, index = { entryMap, mountedOn });
  return index;
}

export function cardValue(engineState, referenceState, context, frame, entry, card, refForIdentity, dynamicsById, walked = null) {
  const cardRef = refForIdentity(entry.identity.instanceId);
  const mounted = [];
  const { entryMap, mountedOn } = frameIndex(frame);
  const children = mountedOn.get(entry.identity.instanceId) ?? [];
  for (const child of children) {
    if (child.faceDown) continue;
    const physical = resolvePhysical(engineState, entryMap,
      { identity: child.identity, location: child.location }, frame.seatIds, walked);
    const value = cardValue(engineState, referenceState, context, frame, child, physical, refForIdentity, dynamicsById, walked);
    mounted.push(value);
  }
  const dynamics = publicDynamics(dynamicsById, entry);
  return {
    cardRef, ownerSeat: entry.ownerSeat, controllerSeat: entry.controllerSeat,
    location: copyPublicLocation(entry, refForIdentity), definition: definition(own(card, 'id')),
    faceDown: false, status: dynamics.status, computed: dynamics.computed,
    publicCounters: structuredClone(dynamics.status.counters), mounted
  };
}
