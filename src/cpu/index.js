// The CPU of a match, chosen by name.
//
//   listCpus()                          what the player can choose from (catalog.js)
//   await preloadCpu(cpuId)             loads a learned CPU's code (it is split off the main bundle); call it before the match is mounted
//   createCpu({ cpuId, matchId, seatId, storage, now, onSwitch })
//                                       -> { ok: true, value: { policy, id(), stats(), switches(), onSwitch(listener) } }
//
// `policy` has the shape of the game's own CPU (simple-ai-policy.js): (query, commandId, queryAction, lookahead) => { ok, value: { commandId, expectedRevision, action } } or a failure.
// A learned CPU sees only the seat's query and the planner of its own port (queryAction), like the simple CPU; what it cannot decide (a spell, a window to answer, a board it has
// already tried) is handed to the simple CPU, which is how the frozen CPUs are made (view.baseline()).
// `lookahead` is session.lookahead(seat) (match-session-controller.js): for a CPU that reads ahead (beatZIG) the policy opens, only when it needs it, the states the reader may try moves
// on (view.sim, made by src/cpu/lookahead from what the seat has seen). A CPU that reads ahead and is not given it plays as the lighter one (reason 'no-lookahead'), never without its reader.
//
// Each decision is timed. When this device is too slow for the CPU (monitor.js; the lines are the CPU's own: timingLinesFor), the CPU gives way to the next lighter one (catalog.js LIGHTER)
// for the rest of the match, the listeners are told, and the device remembers it (`simple-zeke.cpu-slow`) so that the next match starts with the lighter one. A learned CPU that throws is
// replaced the same way.
//
// Where a CPU thinks (catalog.js `worker`): a CPU with `worker: true` plays its decisions in a Worker (src/cpu/worker) when the page has one, so that the screen is not held while it thinks; its
// `policy` then returns a Promise of the result, and what it measures is its thinking time in the Worker. Everything the Worker is given is made here from what the seat sees
// (worker/protocol.js). A page without a Worker, a Worker that fails, and a CPU without `worker`, play on this thread, as before: `policy` returns the result itself. A decision that takes longer than the CPU's
// maxDecisionMs (monitor.js) is played, that one time, by the next lighter CPU, and the CPU plays the next decision.
//
// `onThinking(listener)` is told when a decision starts and when it ends: { phase: 'start' | 'end', cpuId, seatId, commandId, via: 'worker' | 'main', ms (at the end), capped, failed }, and
// `thinking()` says whether one is under way, for a screen that shows the CPU is thinking.
import { chooseSimpleAiIntent, chooseSimpleAiIntentDry } from '../adapters/simple-ai-policy.js';
import { DEFAULT_CPU_ID, LIGHTER, catalogEntry, cpuAvailable, listCpus } from './catalog.js';
import { createTimingMonitor, percentile, timingLinesFor } from './monitor.js';
import { defaultWorkerFactory } from './worker/spawn.js';
import { sharedWorkerClient } from './worker/client.js';
import { planAnswers } from './worker/oracle.js';

export { DEFAULT_CPU_ID, listCpus };
export const SLOW_HINT_KEY = 'simple-zeke.cpu-slow';

const loaded = new Map();            // cpu id -> the module's default export (a learned CPU: { id, create() })
let loadedHost = null;               // the lookahead host (src/cpu/lookahead), loaded with the first CPU that reads ahead

export async function preloadCpu(cpuId, { allowStale = false } = {}) {
  const entry = catalogEntry(cpuId);
  if (!entry || !cpuAvailable(entry, { allowStale })) return { ok: false, error: { code: 'CPU_NOT_AVAILABLE' } };
  if (!entry.load || loaded.has(cpuId)) return { ok: true };
  try {
    const module = await entry.load();
    if (entry.needsLookahead) loadedHost ??= (await entry.loadLookahead()).lookaheadHost;
    loaded.set(cpuId, module.default);
    // the CPUs it gives way to are loaded with it: a CPU that is too slow (or that throws) hands over to the next lighter one at once, and that one has to be there (best effort: one that cannot
    // be loaded is skipped when the time comes)
    for (let next = LIGHTER[cpuId]; next && next !== 'simple'; next = LIGHTER[next]) await preloadCpu(next, { allowStale });
    // a CPU that plays in the Worker has its code loaded there too, so that its first decision does not wait for it (a Worker that cannot load it is not a reason not to play: this thread does)
    if (entry.worker) await sharedWorkerClient(defaultWorkerFactory())?.call({ type: 'load', cpuId }, { timeoutMs: 30000 }).catch(() => null);
    return { ok: true };
  } catch {
    return { ok: false, error: { code: 'CPU_LOAD_FAILED' } };
  }
}

const now = () => (globalThis.performance?.now ? globalThis.performance.now() : Date.now());

function readHint(storage) {
  try {
    const value = JSON.parse(storage?.getItem(SLOW_HINT_KEY) ?? 'null');
    return typeof value?.id === 'string' ? value.id : null;
  } catch { return null; }
}
function writeHint(storage, id) {
  try { storage?.setItem(SLOW_HINT_KEY, JSON.stringify({ id, at: new Date().toISOString() })); } catch { /* the device keeps nothing: the next match measures again */ }
}
export function clearSlowHint(storage) {
  try { storage?.removeItem(SLOW_HINT_KEY); } catch { /* nothing to clear */ }
}

// is `id` lighter than (or the same as) `limit`? walk down from `limit`
function atOrBelow(id, limit) {
  for (let step = limit; step !== null && step !== undefined; step = LIGHTER[step]) if (step === id) return true;
  return false;
}

// the function that plays one CPU: (query, commandId, queryAction) => result
function runnerFor(cpuId, seatId, modules, host) {
  const entry = catalogEntry(cpuId);
  if (!entry.load) return chooseSimpleAiIntent;
  const module = modules[cpuId];
  if (!module) return null;
  // a CPU that says what it reads (simReads) has the host open its decisions with those reads
  const reading = module.simReads && host ? Object.freeze({ open: input => host.open({ ...input, reads: module.simReads }) }) : host;
  const cpu = module.create();        // its own memory of the turn: one for each seat of each match
  return (query, commandId, queryAction, openLookahead) => {
    const view = { query, queryAction, commandId, seatId, baseline: () => chooseSimpleAiIntent(query, commandId, queryAction) };
    // The reader's states are opened when the CPU first asks for them, and not for a window to answer (the frozen CPU reads ahead on a move of its own turn only).
    if (entry.needsLookahead && query.requiredInput === null && typeof openLookahead === 'function') {
      let decision; let asked = false;
      Object.defineProperty(view, 'sim', { enumerable: true, get() { if (!asked) { asked = true; decision = openLookahead(reading); } return decision ?? undefined; } });
    }
    return cpu.choose(view);
  };
}

let sessionSerial = 0;
const WATCHDOG_EXTRA_MS = 4000;    // how long past its own time limit a Worker may take before it is taken for lost
const WATCHDOG_MS = 15000;         // for a CPU with no time limit
const KEPT_PREP = 2000;

// worker: the Worker client to play the `worker: true` CPUs on (src/cpu/worker/client.js); undefined = the page's own, if it can have one; null = none (every CPU plays on this thread)
export function createCpu({ cpuId = DEFAULT_CPU_ID, matchId = null, seatId = null, storage = null, clock = now, onSwitch = null, allowStale = false, lines = {}, cpuModules = null, lookaheadHost = null, worker = undefined } = {}) {
  if (!catalogEntry(cpuId)) return { ok: false, error: { code: 'CPU_UNKNOWN' } };
  const listeners = onSwitch ? [onSwitch] : [];
  const thinkers = [];
  const switches = [];
  const session = `s${++sessionSerial}`;
  let currentId = cpuId;
  // the clock is the machine's own: decisions are timed by it (a Worker's by its own), and one past its CPU's maxDecisionMs is cut short. A clock that is given (tests, the bench) is the only time there is.
  const timed = clock === now;
  // cpuModules replaces what preloadCpu loaded (tests only)
  const modules = cpuModules ?? Object.fromEntries(loaded);
  const host = lookaheadHost ?? loadedHost;
  const client = worker === undefined ? sharedWorkerClient(defaultWorkerFactory()) : worker;
  const usable = id => cpuAvailable(catalogEntry(id), { allowStale }) && (!catalogEntry(id).load || Boolean(modules[id]) && (!catalogEntry(id).needsLookahead || Boolean(host)));
  const switchTo = (to, reason, detail = {}) => {
    const record = { from: currentId, to, reason, ...detail };
    switches.push(record);
    currentId = to;
    for (const listener of listeners) { try { listener(record); } catch { /* a listener's error is not the CPU's */ } }
  };
  // the choice is not usable (not offered for these rules, or its code is not loaded): the lighter one plays, and the player is told
  while (!usable(currentId) && LIGHTER[currentId] !== null && LIGHTER[currentId] !== undefined) {
    const to = LIGHTER[currentId];
    const reason = cpuAvailable(catalogEntry(currentId), { allowStale }) ? 'not-loaded' : 'not-available';
    switches.push({ from: currentId, to, reason }); currentId = to;
  }
  // this device was too slow for it before: start at the lighter one
  const hint = readHint(storage);
  if (hint && catalogEntry(hint) && !atOrBelow(currentId, hint)) {
    const to = hint;
    if (usable(to)) { switches.push({ from: currentId, to, reason: 'device-slow-before' }); currentId = to; }
  }
  const linesOf = id => timingLinesFor(id, lines);
  const mainRuns = new Map();                // cpu id -> the function that plays it on this thread (its own memory)
  const mainRunOf = id => { if (!mainRuns.has(id)) mainRuns.set(id, runnerFor(id, seatId, modules, host)); return mainRuns.get(id); };
  let monitor = createTimingMonitor(linesOf(currentId));
  const history = [];                        // { id, stats } of the CPUs that have played, the current one last when stats() is read
  const capped = new Map();                  // cpu id -> how many of its decisions were cut short
  const retired = new Map();                 // cpu id -> why it plays on this thread although it could play in the Worker
  const fallbacks = [];
  const prepared = [];                       // the time each Worker decision held this thread (made the packet and handled the answer), ms
  let viaWorkerN = 0;
  let thinking = false;
  let disposed = false;

  const setThinking = (phase, detail) => {
    thinking = phase === 'start';
    const event = { phase, seatId, ...detail };
    for (const listener of thinkers) { try { listener(event); } catch { /* a listener's error is not the CPU's */ } }
  };
  const lighter = (reason, detail = {}) => {
    const to = LIGHTER[currentId];
    if (to === null || to === undefined) return false;
    history.push({ id: currentId, ...monitor.stats(), capped: capped.get(currentId) ?? 0 });
    // the first one below that is loaded (the chain is loaded with the CPU: preloadCpu); simple always is
    let next = to;
    while (next !== 'simple' && !usable(next)) next = LIGHTER[next] ?? 'simple';
    if (reason === 'slow') writeHint(storage, next);
    const left = currentId;
    mainRuns.delete(left);
    switchTo(next, reason, detail);
    if (client?.alive) client.post({ type: 'drop', session, cpuId: left });
    monitor = createTimingMonitor(linesOf(currentId));
    return true;
  };
  const workerFor = id => Boolean(client?.alive) && catalogEntry(id).worker === true && !retired.has(id) && usable(id);

  // a decision on this thread: the result itself
  const playHere = (query, commandId, queryAction, openLookahead, started) => {
    let result;
    try {
      result = mainRunOf(currentId)(query, commandId, queryAction, openLookahead);
    } catch {
      // the learned CPU is replaced; this decision is the simple CPU's
      if (currentId !== 'simple') lighter('error');
      return chooseSimpleAiIntent(query, commandId, queryAction);
    }
    if (currentId !== 'simple') {
      const verdict = monitor.record(clock() - started);
      if (verdict.slow) lighter('slow', { median: verdict.median, p95: verdict.p95 });
    } else monitor.record(clock() - started);
    return result;
  };

  // what the Worker is sent for one decision of CPU `id`, made here from what the seat sees; null if the Worker cannot be sent it
  const send = (id, query, commandId, queryAction, openLookahead, deadlineMs) => {
    const entry = catalogEntry(id);
    const prepStart = now();
    const dry = chooseSimpleAiIntentDry(query, commandId, queryAction);
    const plan = entry.plan === 'depth1' ? planAnswers(query, queryAction) : {};
    let sim = null;
    // the lookahead is opened here, where the match is, and what is sent is the re-drawn states (lookahead/host.js transfer)
    if (entry.needsLookahead && query.requiredInput === null && typeof openLookahead === 'function') {
      sim = openLookahead(Object.freeze({ open: input => host.prepare(input).transfer(entry.simWorlds ?? 2) })) ?? null;
    }
    const message = { type: 'decide', session, cpuId: id, seatId, commandId, query, plan, baseline: dry.result, sim, deadlineMs };
    const timeoutMs = (deadlineMs ?? WATCHDOG_MS) + WATCHDOG_EXTRA_MS;
    const reply = client.call(message, { timeoutMs });
    return { reply, dry, prepMs: now() - prepStart };
  };
  const noteHeld = ms => { if (prepared.length < KEPT_PREP) prepared.push(ms); };

  // the decision of the current CPU, played in the Worker: a Promise of the result
  const playThere = async (query, commandId, queryAction, openLookahead, started) => {
    const id = currentId;
    const deadlineMs = timed ? (linesOf(id).maxDecisionMs ?? null) : null;
    let sent;
    let answer;
    try {
      sent = send(id, query, commandId, queryAction, openLookahead, deadlineMs);
      answer = await sent.reply;
    } catch (error) {
      // the Worker is gone or did not answer: this thread plays from now on, this decision first
      retired.set(id, String(error?.message ?? error));
      fallbacks.push({ id, reason: retired.get(id), decision: viaWorkerN });
      return playHere(query, commandId, queryAction, openLookahead, clock());
    }
    viaWorkerN += 1;
    const back = now();
    try {
      if (answer.type === 'decided') {
        if (answer.baselineCalls > 0) sent.dry.commit();
        const verdict = currentId !== 'simple' ? monitor.record(timed ? answer.elapsedMs : clock() - started) : monitor.record(0);
        if (verdict.slow) lighter('slow', { median: verdict.median, p95: verdict.p95 });
        return answer.result;
      }
      if (answer.type === 'deadline') {
        // too long for this one: the next lighter CPU plays this decision, and this CPU the next
        capped.set(id, (capped.get(id) ?? 0) + 1);
        monitor.record(answer.elapsedMs);
        return await playLighter(id, query, commandId, queryAction, openLookahead);
      }
      if (answer.type === 'miss') {
        // a call of the planner that was not prepared (a bug in worker/oracle.js, which the tests look for): this CPU plays on this thread from now on
        retired.set(id, 'oracle-miss');
        fallbacks.push({ id, reason: 'oracle-miss', decision: viaWorkerN });
        return playHere(query, commandId, queryAction, openLookahead, clock());
      }
      // the CPU threw: it is replaced; this decision is the simple CPU's
      if (currentId !== 'simple') lighter('error');
      return chooseSimpleAiIntent(query, commandId, queryAction);
    } finally { noteHeld(sent.prepMs + (now() - back)); }
  };
  // one decision by the first CPU below `id` that can play it (the CPU `id` stays the one that plays)
  const playLighter = async (id, query, commandId, queryAction, openLookahead) => {
    let next = LIGHTER[id];
    while (next && !usable(next)) next = LIGHTER[next];
    if (!next || next === 'simple') return chooseSimpleAiIntent(query, commandId, queryAction);
    if (workerFor(next)) {
      try {
        const sent = send(next, query, commandId, queryAction, openLookahead, null);
        const answer = await sent.reply;
        if (answer.type === 'decided') { if (answer.baselineCalls > 0) sent.dry.commit(); return answer.result; }
      } catch (error) {
        retired.set(next, String(error?.message ?? error));
        fallbacks.push({ id: next, reason: retired.get(next), decision: viaWorkerN });
      }
    } else {
      try { return mainRunOf(next)(query, commandId, queryAction, openLookahead); } catch { /* the simple CPU plays it */ }
    }
    return chooseSimpleAiIntent(query, commandId, queryAction);
  };

  const policy = (query, commandId, queryAction = null, openLookahead = null) => {
    // a CPU that reads ahead, given nothing to read ahead with, is not itself: the lighter one plays, and the player is told
    if (catalogEntry(currentId).needsLookahead && typeof openLookahead !== 'function') lighter('no-lookahead');
    const started = clock();
    const startedAt = now();
    const idAtStart = currentId;
    const cappedBefore = capped.get(idAtStart) ?? 0;
    const there = workerFor(idAtStart);
    setThinking('start', { cpuId: idAtStart, commandId, via: there ? 'worker' : 'main' });
    const finish = (result, via) => {
      setThinking('end', { cpuId: idAtStart, commandId, via, ms: Math.round((now() - startedAt) * 10) / 10, failed: !result?.ok, capped: (capped.get(idAtStart) ?? 0) > cappedBefore });
      return result;
    };
    if (there) return playThere(query, commandId, queryAction, openLookahead, started).then(result => finish(result, 'worker'), error => { finish(null, 'worker'); throw error; });
    try { return finish(playHere(query, commandId, queryAction, openLookahead, started), 'main'); } catch (error) { finish(null, 'main'); throw error; }
  };

  return { ok: true, value: {
    policy,
    id: () => currentId,
    chosen: cpuId,
    onSwitch: listener => { if (typeof listener === 'function') listeners.push(listener); },
    onThinking: listener => { if (typeof listener === 'function') thinkers.push(listener); },
    thinking: () => thinking,
    switches: () => switches.map(entry => ({ ...entry })),
    // the CPU's memory in the Worker is forgotten; a CPU that is disposed plays no more
    dispose() { if (!disposed) { disposed = true; if (client?.alive) client.post({ type: 'drop', session }); } return { ok: true, value: null }; },
    // for the match log: { chosen, played: [{ id, n, median, p95, max, capped }...], switches: [...], worker }
    // worker: how the decisions were played: n in the Worker, how long each held this thread (ms), the CPUs that came back to this thread and why
    stats: () => ({ chosen: cpuId, matchId, seatId,
      played: [...history, { id: currentId, ...monitor.stats(), capped: capped.get(currentId) ?? 0 }],
      switches: switches.map(entry => ({ ...entry })),
      worker: { used: Boolean(client), decisions: viaWorkerN, held: { n: prepared.length, median: percentile(prepared, 0.5), p95: percentile(prepared, 0.95), max: percentile(prepared, 1) }, fallbacks: fallbacks.map(entry => ({ ...entry })) } })
  } };
}
