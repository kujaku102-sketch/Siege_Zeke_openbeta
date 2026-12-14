import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createNewMatchSessionController } from '../src/adapters/match-session-controller.js';
import { chooseSimpleAiIntent, chooseSimpleAiIntentDry, forgetSimpleAiMemory } from '../src/adapters/simple-ai-policy.js';
import { createCpu, preloadCpu } from '../src/cpu/index.js';
import { catalogEntry, listCpus } from '../src/cpu/catalog.js';
import { CPU_TIMING_LINES, TIMING_LINES, createTimingMonitor, timingLinesFor } from '../src/cpu/monitor.js';
import { createWorkerClient } from '../src/cpu/worker/client.js';
import { planAnswers } from '../src/cpu/worker/oracle.js';
import { planKey } from '../src/cpu/worker/protocol.js';
import { inProcessWorkerFactory, nodeWorkerFactory } from './helpers/cpu-worker-transports.mjs';
import { WORKER_LOADERS } from './helpers/cpu-worker-loaders.mjs';
import lightZIG from '../src/cpu/zig/lightZIG.mjs';

// A CPU that plays in a Worker (src/cpu/worker): what it has to be, and what the game does when it is not. The hidden-information checks on what is sent to it are in tests/cpu-lookahead.test.js.

const runtimeConfig = (matchId, seed, playerDeckId, aiDeckId) => ({ matchId, seatIds: ['player', 'ai'], seed, ruleVersion: '2.0', cardVersion: 'public',
  gameOptions: { mode: 'ai', playerDeckId, aiDeckId, playerUserId: 'doors_zx', aiUserId: 'doors_zx', openingProtocol: 'v2.4' } });
const DECKS = ['start-red', 'start-yellow', 'start-purple', 'start-blue', 'start-black', 'start-green', 'start-orange'];
const decksOf = seed => [DECKS[seed % 7], DECKS[(seed * 3 + 1) % 7]];

// Plays a match to its end (or `steps` commands); `decide(seat, query, commandId, queryAction, session)` answers for both seats, now or later. Returns what the match recorded, with the
// answer to a window named by where it is in the window's options (a match names its options at random: the same match played twice names them differently).
async function playRecorded({ matchId, seed, steps = 3000, decide }) {
  const [playerDeck, aiDeck] = decksOf(seed);
  const made = createNewMatchSessionController({ sessionGeneration: 1, runtimeConfig: runtimeConfig(matchId, seed, playerDeck, aiDeck) });
  assert.equal(made.ok, true, JSON.stringify(made));
  const session = made.value;
  const where = [];
  let serial = 0;
  for (let step = 0; step < steps; step += 1) {
    const queries = { player: session.port('player').value.query().value, ai: session.port('ai').value.query().value };
    if (queries.player.status.finished) break;
    const actor = queries.player.requiredInput?.canAnswer ? 'player' : queries.ai.requiredInput?.canAnswer ? 'ai' : queries.player.status.activeSeat;
    const port = session.port(actor).value;
    const intent = await decide(actor, queries[actor], `c${++serial}`, input => port.queryAction(input), session);
    assert.equal(intent.ok, true, JSON.stringify(intent));
    where.push(intent.value.action.optionIds ? intent.value.action.optionIds.map(id => queries[actor].requiredInput?.options?.findIndex(option => option.optionId === id)) : null);
    assert.equal(port.submit(intent.value).ok, true);
  }
  return { commands: session.matchRecord().value.commands.map((command, at) => JSON.stringify(command.action?.optionIds ? { ...command, action: { ...command.action, optionIds: where[at] } } : command)), session };
}

// the first position in a match where `seat` can make a move of its own turn (no window open), after `from` commands of the simple CPU
function aMove(seed, from) {
  const [playerDeck, aiDeck] = decksOf(seed);
  const session = createNewMatchSessionController({ sessionGeneration: 1, runtimeConfig: runtimeConfig(`move-${seed}-${from}`, seed, playerDeck, aiDeck) }).value;
  let serial = 0;
  for (let step = 0; step < 400; step += 1) {
    const queries = { player: session.port('player').value.query().value, ai: session.port('ai').value.query().value };
    const actor = queries.player.requiredInput?.canAnswer ? 'player' : queries.ai.requiredInput?.canAnswer ? 'ai' : queries.player.status.activeSeat;
    const query = queries[actor];
    const port = session.port(actor).value;
    if (step >= from && query.requiredInput === null && query.legalActions.some(entry => entry.kind !== 'fixed' || entry.action?.type !== 'endTurn')) return { session, seat: actor, port, query };
    assert.equal(port.submit(chooseSimpleAiIntent(query, `m:${++serial}`, input => port.queryAction(input)).value).ok, true);
  }
  throw new Error('no position with a move');
}

// ---- which CPUs, and the lists that must agree

test('the CPUs of the catalog that play in a Worker are the ones the Worker has the code of, and the ones that plan with the planner say so', async () => {
  const flagged = listCpus().map(entry => entry.id).filter(id => catalogEntry(id).worker === true).sort();
  assert.deepEqual(flagged, Object.keys(WORKER_LOADERS).sort());
  const source = readFileSync(new URL('../src/cpu/worker/cpu-worker.js', import.meta.url), 'utf8');
  for (const id of flagged) assert.match(source, new RegExp(`\\b${id}: \\(\\) => import\\('\\.\\./(zig|deep)/`), `${id} is in the Worker's entry`);
  // the loaders of the tests and the Worker's entry load the same files
  for (const id of flagged) assert.equal((await WORKER_LOADERS[id]()).default.create instanceof Function, true);
  // a CPU of the learned family asks the planner (zig/<line>/candidates.mjs): the main thread answers its calls before the decision is sent
  for (const id of ['beatZIG', 'lightZIG', 'controlZIG']) assert.equal(catalogEntry(id).plan, 'depth1');
  assert.equal(catalogEntry('deepT3').plan, undefined);
  assert.equal(catalogEntry('simple').worker, undefined, 'the simple CPU is the game\'s own: it is what the others fall back on, and it decides here');
});

// ---- the same play

for (const [cpuId, seeds] of [['lightZIG', [1, 2]], ['controlZIG', [3]], ['beatZIG', [1, 4]]]) {
  test(`${cpuId} in the Worker plays the matches it plays on this thread, command for command`, async () => {
    assert.equal((await preloadCpu(cpuId)).ok, true);
    for (const seed of seeds) {
      const play = async (worker) => {
        forgetSimpleAiMemory();
        const client = worker ? createWorkerClient(inProcessWorkerFactory()) : null;
        const cpus = { player: createCpu({ cpuId, seatId: 'player', clock: () => 0, worker: client }).value, ai: createCpu({ cpuId, seatId: 'ai', clock: () => 0, worker: client }).value };
        const played = await playRecorded({ matchId: `same-${cpuId}-${seed}`, seed, decide: (actor, query, commandId, queryAction, session) => cpus[actor].policy(query, commandId, queryAction, session.lookahead(actor).value) });
        const stats = [cpus.player.stats(), cpus.ai.stats()];
        for (const cpu of Object.values(cpus)) cpu.dispose();
        client?.terminate();
        return { ...played, stats };
      };
      const here = await play(false);
      const there = await play(true);
      assert.ok(here.commands.length > 40);
      assert.deepEqual(there.commands, here.commands, `${cpuId} seed ${seed}`);
      for (const stats of there.stats) {
        assert.equal(stats.worker.fallbacks.length, 0, JSON.stringify(stats.worker.fallbacks));
        assert.ok(stats.worker.decisions > 10, 'its decisions were played in the Worker');
        assert.equal(stats.played[0].id, cpuId);
      }
    }
  });
}

test('deepT3 in the Worker plays the opening of a match it plays on this thread, command for command', async () => {
  assert.equal((await preloadCpu('deepT3')).ok, true);
  const play = async (worker) => {
    forgetSimpleAiMemory();
    const client = worker ? createWorkerClient(inProcessWorkerFactory()) : null;
    const cpus = { player: createCpu({ cpuId: 'deepT3', seatId: 'player', clock: () => 0, worker: client }).value, ai: createCpu({ cpuId: 'deepT3', seatId: 'ai', clock: () => 0, worker: client }).value };
    const played = await playRecorded({ matchId: 'same-deep', seed: 2, steps: 70, decide: (actor, query, commandId, queryAction, session) => cpus[actor].policy(query, commandId, queryAction, session.lookahead(actor).value) });
    client?.terminate();
    return { ...played, stats: [cpus.player.stats(), cpus.ai.stats()] };
  };
  const here = await play(false);
  const there = await play(true);
  assert.deepEqual(there.commands, here.commands);
  assert.ok(there.stats.every(stats => stats.worker.decisions > 10 && stats.worker.fallbacks.length === 0));
});

test('the answers a CPU in the Worker is given for the planner are every call the learned CPUs make: none is missed over whole matches', async () => {
  // (a call that is not answered makes the Worker say so, and the CPU play on this thread: stats().worker.fallbacks. The matches above had none; here the calls are counted.)
  assert.equal((await preloadCpu('lightZIG')).ok, true);
  const { session, port, query } = aMove(5, 20);
  const answers = planAnswers(query, input => port.queryAction(input));
  assert.ok(Object.keys(answers).length >= query.legalActions.filter(entry => entry.kind === 'intent').length);
  // what the CPU itself asks (zig/lightZIG/candidates.mjs) is a subset: every call of a decision, recorded
  const asked = [];
  forgetSimpleAiMemory();
  const cpu = createCpu({ cpuId: 'lightZIG', seatId: 'player', clock: () => 0, worker: null }).value;
  cpu.policy(query, 'x:1', input => { asked.push(planKey(input)); return port.queryAction(input); }, session.lookahead(query.status.viewerSeat).value);
  assert.ok(asked.length > 0);
  for (const key of asked) assert.ok(Object.hasOwn(answers, key), `not answered: ${key}`);
});

// ---- thinking

test('a decision is told as it starts and as it ends, in the Worker and on this thread', async () => {
  assert.equal((await preloadCpu('lightZIG')).ok, true);
  for (const worker of [createWorkerClient(inProcessWorkerFactory()), null]) {
    const { session, seat, port, query } = aMove(3, 18);
    const cpu = createCpu({ cpuId: 'lightZIG', seatId: seat, clock: () => 0, worker }).value;
    const heard = [];
    cpu.onThinking(event => heard.push({ ...event, during: cpu.thinking() }));
    assert.equal(cpu.thinking(), false);
    const pending = cpu.policy(query, 'think:1', input => port.queryAction(input), session.lookahead(seat).value);
    if (worker) assert.equal(cpu.thinking(), true, 'in the Worker it is thinking from the call on, until the answer comes (on this thread the call itself is the thinking)');
    const result = await pending;
    assert.equal(result.ok, true);
    assert.equal(cpu.thinking(), false);
    assert.deepEqual(heard.map(event => [event.phase, event.during]), [['start', true], ['end', false]], 'told while it is thinking, and when it is not');
    assert.deepEqual(heard.map(event => event.via), [worker ? 'worker' : 'main', worker ? 'worker' : 'main']);
    assert.equal(heard[0].cpuId, 'lightZIG'); assert.equal(heard[0].seatId, seat); assert.equal(heard[0].commandId, 'think:1');
    assert.equal(typeof heard[1].ms, 'number'); assert.equal(heard[1].failed, false); assert.equal(heard[1].capped, false);
    worker?.terminate();
  }
});

// ---- when the Worker cannot

test('a Worker that dies is played without: this thread plays the decision at once and the ones after, the CPU stays the same, and the match log says so', async () => {
  assert.equal((await preloadCpu('lightZIG')).ok, true);
  const dying = () => { const adapter = { onmessage: null, onerror: null, onmessageerror: null, terminate() {}, postMessage() { setImmediate(() => adapter.onerror?.({ message: 'it died' })); } }; return adapter; };
  const client = createWorkerClient(dying);
  const heard = [];
  const cpus = { player: createCpu({ cpuId: 'lightZIG', seatId: 'player', clock: () => 0, worker: client, onSwitch: record => heard.push(record) }).value, ai: chooseSimpleAiIntent };
  const { commands } = await playRecorded({ matchId: 'dead-worker', seed: 6, steps: 200, decide: (actor, query, commandId, queryAction, session) => (actor === 'player' ? cpus.player.policy(query, commandId, queryAction, session.lookahead(actor).value) : cpus.ai(query, commandId, queryAction)) });
  assert.ok(commands.length > 30);
  assert.equal(cpus.player.id(), 'lightZIG', 'not replaced');
  assert.deepEqual(heard, []);
  const stats = cpus.player.stats();
  assert.equal(stats.worker.fallbacks.length, 1);
  assert.equal(stats.worker.fallbacks[0].reason, 'worker: it died');
  assert.equal(stats.worker.decisions, 0);
  assert.equal(client.alive, false);
  // and it plays what it plays on this thread
  forgetSimpleAiMemory();
  const alone = createCpu({ cpuId: 'lightZIG', seatId: 'player', clock: () => 0, worker: null }).value;
  const same = await playRecorded({ matchId: 'dead-worker', seed: 6, steps: 200, decide: (actor, query, commandId, queryAction, session) => (actor === 'player' ? alone.policy(query, commandId, queryAction, session.lookahead(actor).value) : chooseSimpleAiIntent(query, commandId, queryAction)) });
  assert.deepEqual(commands, same.commands);
});

test('a Worker that does not answer in time is taken for lost, and a call waiting is not left waiting', async () => {
  let terminated = false;
  const silent = () => ({ onmessage: null, onerror: null, onmessageerror: null, terminate() { terminated = true; }, postMessage() {} });
  const client = createWorkerClient(silent);
  await assert.rejects(client.call({ type: 'decide' }, { timeoutMs: 20 }), /no answer in time/);
  assert.equal(client.alive, false);
  assert.equal(terminated, true);
  await assert.rejects(client.call({ type: 'decide' }), /not running/);
  const broken = createWorkerClient(() => { throw new Error('no Worker here'); });
  assert.equal(broken.alive, false);
});

test('a call of the planner that was not prepared makes the CPU play on this thread, and is told', async () => {
  assert.equal((await preloadCpu('lightZIG')).ok, true);
  const asking = { default: { create: () => ({ choose(view) { return view.queryAction({ expectedRevision: 0, actionId: 'not-prepared', selections: [] }); } }) } };
  const client = createWorkerClient(inProcessWorkerFactory({ loaders: { ...WORKER_LOADERS, lightZIG: async () => asking } }));
  const { session, seat, port, query } = aMove(2, 16);
  forgetSimpleAiMemory();
  const cpu = createCpu({ cpuId: 'lightZIG', seatId: seat, clock: () => 0, worker: client, cpuModules: { lightZIG } }).value;
  const result = await cpu.policy(query, 'miss:1', input => port.queryAction(input), session.lookahead(seat).value);
  assert.equal(result.ok, true);
  assert.equal(cpu.id(), 'lightZIG');
  assert.deepEqual(cpu.stats().worker.fallbacks.map(entry => entry.reason), ['oracle-miss']);
  const next = await cpu.policy(query, 'miss:2', input => port.queryAction(input), session.lookahead(seat).value);
  assert.equal(next.ok, true);
  assert.equal(cpu.stats().worker.decisions, 1, 'the next one did not go to the Worker');
  client.terminate();
});

test('a CPU that throws in the Worker is replaced as one that throws here is, and the decision is the simple CPU\'s', async () => {
  const failing = { default: { create: () => ({ choose() { throw new Error('boom'); } }) } };
  const client = createWorkerClient(inProcessWorkerFactory({ loaders: { ...WORKER_LOADERS, lightZIG: async () => failing } }));
  const { session, seat, port, query } = aMove(2, 16);
  forgetSimpleAiMemory();
  const cpu = createCpu({ cpuId: 'lightZIG', seatId: 'x', clock: () => 0, worker: client, cpuModules: { lightZIG } }).value;
  const result = await cpu.policy(query, 'boom:1', input => port.queryAction(input), session.lookahead(seat).value);
  forgetSimpleAiMemory();
  assert.deepEqual(result, chooseSimpleAiIntent(query, 'boom:1', input => port.queryAction(input)));
  assert.equal(cpu.id(), 'simple');
  assert.equal(cpu.switches()[0].reason, 'error');
  client.terminate();
});

// ---- the time one decision may take

test('a decision that takes longer than the CPU may take is played, that once, by the next lighter CPU, and the CPU plays the next one', async () => {
  assert.equal((await preloadCpu('beatZIG')).ok, true);
  // a deepT3 that reads for ever: the host ends it when its time is over
  const endless = { default: { create: () => ({ choose(view) { for (;;) view.sim.after(view.sim.moves[0].id, 0); } }) } };
  const loaders = { ...WORKER_LOADERS, deepT3: async () => endless };
  const client = createWorkerClient(inProcessWorkerFactory({ loaders }));
  const { default: beatModule } = await import('../src/cpu/zig/beatZIG.mjs');
  const { session, seat, port, query } = aMove(4, 22);
  forgetSimpleAiMemory();
  const cpu = createCpu({ cpuId: 'deepT3', seatId: seat, worker: client, lines: { maxDecisionMs: 60 }, cpuModules: { deepT3: endless.default, beatZIG: beatModule } }).value;
  const events = [];
  cpu.onThinking(event => events.push(event));
  const started = performance.now();
  const result = await cpu.policy(query, 'cap:1', input => port.queryAction(input), session.lookahead(seat).value);
  const took = performance.now() - started;
  assert.equal(result.ok, true);
  assert.ok(took >= 55 && took < 3000, `took ${took} ms`);
  assert.equal(cpu.id(), 'deepT3', 'the CPU is not replaced for it');
  assert.deepEqual(cpu.switches(), []);
  assert.equal(cpu.stats().played[0].capped, 1);
  assert.equal(events.at(-1).capped, true);
  // the move is the one the next lighter CPU makes on this position
  forgetSimpleAiMemory();
  const lighter = createCpu({ cpuId: 'beatZIG', seatId: seat, clock: () => 0, worker: null }).value;
  const expected = lighter.policy(query, 'cap:1', input => port.queryAction(input), session.lookahead(seat).value);
  assert.deepEqual(result, expected);
  client.terminate();
});

test('with a clock that is given there is no limit on a decision: what it does cannot depend on how fast the machine is', async () => {
  assert.equal((await preloadCpu('beatZIG')).ok, true);
  const slow = { default: { create: () => ({ choose(view) { const end = performance.now() + 80; while (performance.now() < end) view.sim.now(0); return { ok: true, value: view.sim.intent(view.sim.moves[0].id, { commandId: view.commandId, expectedRevision: view.query.status.revision }) }; } }) } };
  const client = createWorkerClient(inProcessWorkerFactory({ loaders: { ...WORKER_LOADERS, deepT3: async () => slow } }));
  const { session, seat, port, query } = aMove(4, 22);
  const cpu = createCpu({ cpuId: 'deepT3', seatId: seat, clock: () => 0, worker: client, lines: { maxDecisionMs: 10 }, cpuModules: { deepT3: slow.default } }).value;
  const result = await cpu.policy(query, 'free:1', input => port.queryAction(input), session.lookahead(seat).value);
  assert.equal(result.ok, true);
  assert.equal(cpu.stats().played[0].capped, 0);
  client.terminate();
});

test('the lines of the time a CPU may take are found by its id: the others keep the lines they had', () => {
  assert.deepEqual(timingLinesFor('beatZIG'), { ...TIMING_LINES });
  assert.deepEqual(timingLinesFor('lightZIG'), { ...TIMING_LINES });
  assert.deepEqual(timingLinesFor('controlZIG'), { ...TIMING_LINES });
  assert.deepEqual(timingLinesFor('simple'), { ...TIMING_LINES });
  assert.deepEqual(timingLinesFor('deepT3'), { ...TIMING_LINES, medianMs: 400, p95Ms: 1500, maxDecisionMs: 3000 });
  assert.deepEqual(timingLinesFor('deepT3', { medianMs: 1 }), { ...TIMING_LINES, medianMs: 1, p95Ms: 1500, maxDecisionMs: 3000 });
  assert.equal(TIMING_LINES.medianMs, 100); assert.equal(TIMING_LINES.p95Ms, 250);
  assert.deepEqual(Object.keys(CPU_TIMING_LINES), ['deepT3']);
  // 300 ms a decision is slow for beatZIG and not for deepT3
  for (const [id, slow] of [['beatZIG', true], ['deepT3', false]]) {
    const monitor = createTimingMonitor(timingLinesFor(id));
    let verdict;
    for (let i = 0; i < 25; i += 1) verdict = monitor.record(300);
    assert.equal(verdict.slow, slow, id);
  }
  const monitor = createTimingMonitor(timingLinesFor('deepT3'));
  let verdict; for (let i = 0; i < 25; i += 1) verdict = monitor.record(i % 2 === 0 ? 900 : 1900);
  assert.equal(verdict.slow, true, 'a median or 95% over the lines is slow');
});

// ---- the simple CPU's answer, made before it is known whether it is wanted

test('the simple CPU\'s decision made as a dry run leaves no trace until it is committed, and then leaves what the decision would have', async () => {
  const play = (matchId, dry) => playRecorded({ matchId, seed: 7, decide: (actor, query, commandId, queryAction) => {
    if (!dry) return chooseSimpleAiIntent(query, commandId, queryAction);
    // asked for twice, committed once: asking changes nothing
    const first = chooseSimpleAiIntentDry(query, commandId, queryAction);
    const second = chooseSimpleAiIntentDry(query, commandId, queryAction);
    assert.deepEqual(second.result, first.result);
    first.commit();
    return first.result;
  } });
  forgetSimpleAiMemory();
  const live = await play('dry-run-live', false);
  const dry = await play('dry-run-dry', true);
  assert.ok(live.commands.length > 60);
  assert.deepEqual(dry.commands, live.commands);
});

test('a CPU in a Worker of its own thread plays a decision', { timeout: 60000 }, async () => {
  assert.equal((await preloadCpu('beatZIG')).ok, true);
  const client = createWorkerClient(nodeWorkerFactory());
  try {
    const { session, seat, port, query } = aMove(1, 20);
    forgetSimpleAiMemory();
    const cpu = createCpu({ cpuId: 'beatZIG', seatId: seat, clock: () => 0, worker: client }).value;
    const there = await cpu.policy(query, 'thread:1', input => port.queryAction(input), session.lookahead(seat).value);
    forgetSimpleAiMemory();
    const here = createCpu({ cpuId: 'beatZIG', seatId: seat, clock: () => 0, worker: null }).value.policy(query, 'thread:1', input => port.queryAction(input), session.lookahead(seat).value);
    assert.deepEqual(there, here);
    assert.equal(cpu.stats().worker.decisions, 1);
  } finally { client.terminate(); }
});

test('a CPU that is too slow hands over to the next lighter one, one step at a time, down to the simple CPU', async () => {
  assert.equal((await preloadCpu('deepT3')).ok, true);
  let t = 0; let phase = 0;
  const clock = () => { phase += 1; if (phase % 2 === 1) return t; t += 2000; return t; };      // every decision takes 2 s
  const cheap = lightZIG;                                                                          // (a deepT3 that is cheap to play, so that the test is)
  const heard = [];
  const cpu = createCpu({ cpuId: 'deepT3', seatId: 'player', clock, worker: null, cpuModules: { deepT3: cheap, beatZIG: (await import('../src/cpu/zig/beatZIG.mjs')).default, lightZIG }, onSwitch: record => heard.push(record) }).value;
  await playRecorded({ matchId: 'chain', seed: 3, steps: 90, decide: (actor, query, commandId, queryAction, session) => (actor === 'player' ? cpu.policy(query, commandId, queryAction, session.lookahead(actor).value) : chooseSimpleAiIntent(query, commandId, queryAction)) });
  assert.deepEqual(heard.map(record => [record.from, record.to, record.reason]), [['deepT3', 'beatZIG', 'slow'], ['beatZIG', 'lightZIG', 'slow'], ['lightZIG', 'simple', 'slow']]);
});

test('loading a CPU loads the CPUs it gives way to (checked in a process of its own: what is loaded is kept per process)', async () => {
  const { execFileSync } = await import('node:child_process');
  const code = "import('./src/cpu/index.js').then(async m => { await m.preloadCpu('deepT3'); console.log(['deepT3','beatZIG','lightZIG','controlZIG'].map(id => id + ':' + m.createCpu({ cpuId: id }).value.id()).join(' ')); })";
  const out = execFileSync(process.execPath, ['-e', code], { cwd: new URL('..', import.meta.url), encoding: 'utf8' }).trim();
  assert.equal(out, 'deepT3:deepT3 beatZIG:beatZIG lightZIG:lightZIG controlZIG:lightZIG', 'controlZIG is not in the chain of deepT3: it is not loaded, and the CPU asked for it is the lighter one');
});
