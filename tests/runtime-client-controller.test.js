import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntimeClientController } from '../src/adapters/runtime-client-controller.js';
import { chooseSimpleAiIntent } from '../src/adapters/simple-ai-policy.js';

function scheduler() {
  let serial = 0;
  const tasks = new Map();
  return {
    api: {
      schedule(task) { const token = ++serial; tasks.set(token, task); return token; },
      cancel(token) { tasks.delete(token); }
    },
    get size() { return tasks.size; },
    runOne() {
      const entry = tasks.entries().next().value;
      if (!entry) return false;
      tasks.delete(entry[0]);
      entry[1]();
      return true;
    }
  };
}

function fixedQuery(overrides = {}) {
  return {
    status: {
      revision: 0, viewerSeat: 'seat-b', activeSeat: 'seat-b', progress: 'ready', finished: false,
      ...overrides.status
    },
    observation: {
      turnNumber: 1,
      seats: [
        { seatId: 'seat-a', fortressStr: 20, memory: { current: 5 }, deck: { count: 9 }, hand: { count: 1 }, front: { cards: [] }, back: { cards: [] }, registry: { cards: [] }, trash: { cards: [] }, ban: { cards: [] } },
        { seatId: 'seat-b', fortressStr: 20, memory: { current: 5 }, deck: { count: 9 }, hand: { count: 1, cards: [{ cardRef: 'r:bbbb', definition: { name: '公開手札' }, currentCost: 1 }] }, front: { cards: [] }, back: { cards: [] }, registry: { cards: [] }, trash: { cards: [] }, ban: { cards: [] } }
      ]
    },
    legalActions: [{ actionId: 'action:0:1', kind: 'fixed', action: { type: 'endTurn' } }],
    requiredInput: null,
    ...overrides
  };
}

function scriptedPort(queries, submitKind = 'accepted') {
  let queryIndex = 0;
  const submitted = [];
  return {
    submitted,
    query() { return { ok: true, value: queries[Math.min(queryIndex++, queries.length - 1)] }; },
    submit(intent) {
      submitted.push(structuredClone(intent));
      const rejected = submitKind === 'rejected' || submitKind === 'retry-rejected';
      return { ok: true, value: { kind: submitKind === 'retry-rejected' ? 'retry' : submitKind,
        receipt: { commandId: intent.commandId, status: rejected ? 'rejected' : 'accepted',
          reasonCode: rejected ? 'ACTION_NOT_ALLOWED' : 'ACCEPTED' } } };
    }
  };
}

test('S05-CLIENT-01: each scheduled controller step submits at most one port command', () => {
  const queue = scheduler();
  const port = scriptedPort([
    fixedQuery(),
    fixedQuery({ status: { revision: 1, viewerSeat: 'seat-b', activeSeat: 'seat-b', progress: 'ready', finished: false } }),
    fixedQuery({ status: { revision: 1, viewerSeat: 'seat-b', activeSeat: 'seat-b', progress: 'ready', finished: false } }),
    fixedQuery({ status: { revision: 2, viewerSeat: 'seat-b', activeSeat: 'seat-a', progress: 'ready', finished: false }, legalActions: [] })
  ]);
  const created = createRuntimeClientController({ port, policy: chooseSimpleAiIntent, scheduler: queue.api });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.deepEqual(created.value.start(), { ok: true, value: { kind: 'scheduled' } });
  assert.equal(queue.size, 1);
  queue.runOne();
  assert.equal(port.submitted.length, 1);
  assert.equal(queue.size, 1);
  queue.runOne();
  assert.equal(port.submitted.length, 2);
  assert.equal(queue.size, 0);
  assert.notEqual(port.submitted[0].commandId, port.submitted[1].commandId);
});

test('S05-CLIENT-02: off-turn answering seat submits RequiredInput through the same policy', () => {
  const queue = scheduler();
  const choice = fixedQuery({
    status: {
      revision: 4, viewerSeat: 'seat-b', activeSeat: 'seat-a', progress: 'awaitingInput', finished: false,
      requiredInput: { kind: 'waiting', seatId: 'seat-b' }
    },
    legalActions: [],
    requiredInput: {
      choiceId: 'choice:4:response', kind: 'selection', canAnswer: true, optional: false,
      options: [{ optionId: 'option:1', kind: 'value', label: '応答' }],
      constraints: { kind: 'pick', minimum: 1, maximum: 1, aggregate: null, groups: [] }
    }
  });
  const port = scriptedPort([choice, fixedQuery({
    status: { revision: 5, viewerSeat: 'seat-b', activeSeat: 'seat-a', progress: 'ready', finished: false },
    legalActions: []
  })]);
  const controller = createRuntimeClientController({ port, policy: chooseSimpleAiIntent, scheduler: queue.api }).value;
  controller.start();
  queue.runOne();
  assert.equal(port.submitted.length, 1);
  assert.deepEqual(port.submitted[0].action, {
    type: 'answerChoice', choiceId: 'choice:4:response', optionIds: ['option:1'], allocation: []
  });
});

test('S05-CLIENT-03: dispose cancels queued work and prevents later query or submit', () => {
  const queue = scheduler();
  const port = scriptedPort([fixedQuery()]);
  const controller = createRuntimeClientController({ port, policy: chooseSimpleAiIntent, scheduler: queue.api }).value;
  controller.start();
  assert.equal(queue.size, 1);
  assert.deepEqual(controller.dispose(), { ok: true, value: null });
  assert.equal(queue.size, 0);
  assert.equal(queue.runOne(), false);
  assert.equal(port.submitted.length, 0);
  assert.deepEqual(controller.step(), { ok: false, error: { code: 'RUNTIME_CLIENT_CONTROLLER_DISPOSED' } });
});

test('S05-CLIENT-04: rejected commands stop without legacy fallback or reschedule', () => {
  const queue = scheduler();
  const port = scriptedPort([fixedQuery()], 'rejected');
  const controller = createRuntimeClientController({ port, policy: chooseSimpleAiIntent, scheduler: queue.api }).value;
  controller.start();
  queue.runOne();
  assert.equal(port.submitted.length, 1);
  assert.equal(queue.size, 0);
});

test('S05-CLIENT-04B: retry carrying a rejected receipt also stops', () => {
  const queue = scheduler();
  const port = scriptedPort([fixedQuery()], 'retry-rejected');
  const controller = createRuntimeClientController({ port, policy: chooseSimpleAiIntent, scheduler: queue.api }).value;
  const result = controller.step();
  assert.equal(result.ok, true);
  assert.equal(result.value.kind, 'stopped');
  assert.equal(queue.size, 0);
});

test('S05-CLIENT-05: malformed controller input and getters fail closed', () => {
  assert.deepEqual(createRuntimeClientController(null), {
    ok: false, error: { code: 'INVALID_RUNTIME_CLIENT_CONTROLLER' }
  });
  let called = 0;
  const input = Object.defineProperty({
    policy: chooseSimpleAiIntent, scheduler: scheduler().api
  }, 'port', { enumerable: true, get() { called += 1; return scriptedPort([fixedQuery()]); } });
  assert.deepEqual(createRuntimeClientController(input), {
    ok: false, error: { code: 'INVALID_RUNTIME_CLIENT_CONTROLLER' }
  });
  assert.equal(called, 0);
});

test('S05-CLIENT-06: grouped, allocation, random, and optional input remain policy-driven controller commands', () => {
  const cases = [
    {
      input: {
        choiceId: 'choice:1:group', kind: 'selection', canAnswer: true, optional: false,
        options: ['option:1', 'option:2'].map(optionId => ({ optionId, kind: 'value', label: optionId })),
        constraints: { kind: 'pick', minimum: 2, maximum: 2, aggregate: null, groups: [
          { groupId: 'group:1', minimum: 1, maximum: 1, optionIds: ['option:1'] },
          { groupId: 'group:2', minimum: 1, maximum: 1, optionIds: ['option:2'] }
        ], assignment: 'exclusive' }
      },
      check: action => assert.deepEqual(action.optionIds, ['option:1', 'option:2'])
    },
    {
      input: {
        choiceId: 'choice:1:allocation', kind: 'allocation', canAnswer: true, optional: false,
        options: ['option:1', 'option:2'].map(optionId => ({ optionId, kind: 'value', label: optionId })),
        constraints: { kind: 'allocation', total: 4, minimumPerOption: 2, maximumPerOption: 3,
          allowNoOptions: false, optionIds: ['option:1', 'option:2'] }
      },
      check: action => assert.deepEqual(action.allocation.map(entry => entry.amount), [2, 2])
    },
    {
      input: {
        choiceId: 'choice:1:random', kind: 'selection', canAnswer: true, optional: false,
        options: [], constraints: { kind: 'random', answer: 'commit-empty', count: 2 }
      },
      check: action => assert.deepEqual(action.optionIds, [])
    },
    {
      input: {
        choiceId: 'choice:1:security-rest', kind: 'selection', canAnswer: true, optional: true,
        options: [{ optionId: 'option:1', kind: 'card', cardRef: 'r:card', label: null }],
        constraints: { kind: 'pick', minimum: 0, maximum: 1, aggregate: null, groups: [] }
      },
      check: action => assert.equal(action.type, 'declineChoice')
    }
  ];
  for (const [index, fixture] of cases.entries()) {
    const waiting = fixedQuery({
      status: { revision: index, viewerSeat: 'seat-b', activeSeat: 'seat-a', progress: 'awaitingInput', finished: false,
        requiredInput: { kind: 'waiting', seatId: 'seat-b' } },
      legalActions: [], requiredInput: fixture.input
    });
    const port = scriptedPort([waiting, fixedQuery({
      status: { revision: index + 1, viewerSeat: 'seat-b', activeSeat: 'seat-a', progress: 'ready', finished: false },
      legalActions: []
    })]);
    const controller = createRuntimeClientController({ port, policy: chooseSimpleAiIntent, scheduler: scheduler().api }).value;
    const result = controller.step();
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(port.submitted.length, 1);
    fixture.check(port.submitted[0].action);
  }
});

test('C01: a scheduled task hands the step result to its scheduler, telling failure from idle', () => {
  const returned = [];
  const run = (port, queries) => {
    let task = null;
    const controller = createRuntimeClientController({ port, policy: chooseSimpleAiIntent,
      scheduler: { schedule(next) { task = next; return 1; }, cancel() { task = null; } } }).value;
    controller.start();
    const result = task();
    returned.push(result);
    return { controller, result };
  };
  const stopped = run(scriptedPort([fixedQuery()], 'rejected')).result;
  assert.equal(stopped.ok, true);
  assert.equal(stopped.value.kind, 'stopped');
  const idle = run(scriptedPort([fixedQuery({ status: { activeSeat: 'seat-a' } })])).result;
  assert.deepEqual([idle.ok, idle.value.kind], [true, 'idle']);
  const failing = { query() { return { ok: false, error: { code: 'PORT_DISPOSED' } }; }, submit() { assert.fail('no submit'); } };
  assert.deepEqual(run(failing).result, { ok: false, error: { code: 'PORT_DISPOSED' } });
  const { controller } = run(scriptedPort([fixedQuery()]));
  controller.dispose();
  let late = null;
  const disposed = createRuntimeClientController({ port: scriptedPort([fixedQuery()]), policy: chooseSimpleAiIntent,
    scheduler: { schedule(next) { late = next; return 1; }, cancel() {} } }).value;
  disposed.start(); disposed.dispose();
  assert.deepEqual(late(), { ok: false, error: { code: 'RUNTIME_CLIENT_CONTROLLER_DISPOSED' } });
  assert.equal(returned.length, 4);
});

// ---- a policy that answers later (a CPU that thinks in a Worker answers with a Promise)

const later = (value) => { let release; const promise = new Promise(resolve => { release = () => resolve(value); }); return { promise, release }; };
const intentOf = (query, commandId) => chooseSimpleAiIntent(query, commandId, () => ({ ok: false }));

test('S05-CLIENT-09: a policy that answers with a Promise is stepped as thinking, submitted when it answers, and settled() hears the result', async () => {
  const queue = scheduler();
  const port = scriptedPort([fixedQuery(), fixedQuery(), fixedQuery(), fixedQuery({ status: { revision: 1, viewerSeat: 'seat-b', activeSeat: 'seat-a', progress: 'ready', finished: false }, legalActions: [] })]);
  const wait = later(null);
  const heard = [];
  let asked = 0;
  const policy = (query, commandId) => { asked += 1; return wait.promise.then(() => intentOf(query, commandId)); };
  const controller = createRuntimeClientController({ port, policy, scheduler: queue.api, settled: result => heard.push(result) }).value;
  assert.deepEqual(controller.step(), { ok: true, value: { kind: 'thinking' } });
  assert.equal(port.submitted.length, 0, 'nothing is submitted while it thinks');
  assert.deepEqual(controller.step(), { ok: true, value: { kind: 'thinking' } }, 'a step while it thinks does not ask again');
  assert.equal(asked, 1);
  wait.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(port.submitted.length, 1);
  assert.equal(heard.length, 1);
  assert.equal(heard[0].value.kind, 'submitted');
  assert.equal(controller.step().value.kind === 'thinking', false, 'it is free to decide again');
});

test('S05-CLIENT-10: an answer that comes after the position moved on is not submitted, and the seat decides again', async () => {
  const queue = scheduler();
  const moved = fixedQuery({ status: { revision: 3, viewerSeat: 'seat-b', activeSeat: 'seat-b', progress: 'ready', finished: false } });
  const port = scriptedPort([fixedQuery(), moved]);
  const wait = later(null);
  const heard = [];
  const policy = (query, commandId) => wait.promise.then(() => intentOf(query, commandId));
  const controller = createRuntimeClientController({ port, policy, scheduler: queue.api, settled: result => heard.push(result) }).value;
  controller.step();
  wait.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(port.submitted.length, 0);
  assert.equal(heard[0].value.kind, 'stale');
  assert.equal(queue.size, 1, 'the next step is scheduled');
});

test('S05-CLIENT-11: a controller that is disposed while the CPU thinks submits nothing, and a policy that rejects is a failure that settled() hears', async () => {
  const queue = scheduler();
  const port = scriptedPort([fixedQuery()]);
  const wait = later(null);
  const heard = [];
  const controller = createRuntimeClientController({ port, policy: (query, commandId) => wait.promise.then(() => intentOf(query, commandId)), scheduler: queue.api, settled: result => heard.push(result) }).value;
  controller.step();
  controller.dispose();
  wait.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(port.submitted.length, 0);
  assert.equal(queue.size, 0);
  const failing = createRuntimeClientController({ port: scriptedPort([fixedQuery()]), policy: () => Promise.reject(new Error('x')), scheduler: scheduler().api, settled: result => heard.push(result) }).value;
  failing.step();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(heard.at(-1).ok, false);
  assert.equal(heard.at(-1).error.code, 'RUNTIME_CLIENT_POLICY_FAILED');
});

test('S05-CLIENT-12: settled must be a function, and nothing else is allowed in the options', () => {
  const port = scriptedPort([fixedQuery()]);
  assert.equal(createRuntimeClientController({ port, policy: chooseSimpleAiIntent, scheduler: scheduler().api, settled: 1 }).ok, false);
  assert.equal(createRuntimeClientController({ port, policy: chooseSimpleAiIntent, scheduler: scheduler().api, extra: () => {} }).ok, false);
});
