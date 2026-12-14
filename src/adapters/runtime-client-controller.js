const failure = code => ({ ok: false, error: { code } });

function actionable(query) {
  if (query?.status?.finished === true) return false;
  if (query?.requiredInput?.canAnswer === true) return true;
  return query?.status?.progress === 'ready'
    && query.status.activeSeat === query.status.viewerSeat
    && Array.isArray(query.legalActions) && query.legalActions.length > 0;
}

export function createRuntimeClientController(input) {
  if (input === null || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype
    || Reflect.ownKeys(input).length < 3 || Reflect.ownKeys(input).length > 5
    || Reflect.ownKeys(input).some(key => typeof key !== 'string' || !['port', 'policy', 'scheduler', 'lookahead', 'settled'].includes(key))) {
    return failure('INVALID_RUNTIME_CLIENT_CONTROLLER');
  }
  const values = {};
  for (const key of ['port', 'policy', 'scheduler']) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
      return failure('INVALID_RUNTIME_CLIENT_CONTROLLER');
    }
    values[key] = descriptor.value;
  }
  // Optional: session.lookahead(seat), for a policy that reads ahead (it is handed to the policy as its 4th argument).
  const lookaheadDescriptor = Object.getOwnPropertyDescriptor(input, 'lookahead');
  if (lookaheadDescriptor && (!lookaheadDescriptor.enumerable || !Object.hasOwn(lookaheadDescriptor, 'value')
    || typeof lookaheadDescriptor.value !== 'function')) return failure('INVALID_RUNTIME_CLIENT_CONTROLLER');
  const lookahead = lookaheadDescriptor ? lookaheadDescriptor.value : null;
  // Optional: settled(result), heard when a decision that was still being thought out (the policy answered with a Promise: a CPU that thinks in a Worker) has been played, with the result a step
  // returns. The step that started it returned { kind: 'thinking' } at once.
  const settledDescriptor = Object.getOwnPropertyDescriptor(input, 'settled');
  if (settledDescriptor && (!settledDescriptor.enumerable || !Object.hasOwn(settledDescriptor, 'value')
    || typeof settledDescriptor.value !== 'function')) return failure('INVALID_RUNTIME_CLIENT_CONTROLLER');
  const settled = settledDescriptor ? settledDescriptor.value : null;
  const { port, policy, scheduler } = values;
  if (!port || typeof port.query !== 'function' || typeof port.submit !== 'function'
    || typeof policy !== 'function' || !scheduler || typeof scheduler.schedule !== 'function'
    || typeof scheduler.cancel !== 'function') return failure('INVALID_RUNTIME_CLIENT_CONTROLLER');

  let disposed = false;
  let scheduled = null;
  let running = false;
  let serial = 0;

  const scheduleNext = () => {
    if (disposed || scheduled !== null) return false;
    let fired = false;
    const task = () => {
      if (fired) return;
      fired = true;
      scheduled = null;
      return !disposed ? step() : failure('RUNTIME_CLIENT_CONTROLLER_DISPOSED');
    };
    const token = scheduler.schedule(task);
    if (token === undefined || token === null) return false;
    scheduled = token;
    return true;
  };

  let deciding = false;      // the policy has answered with a Promise that has not settled

  // what follows the policy's answer: it is submitted, and the next step is scheduled while the seat can act
  const conclude = (before, commandId, viewerSeat, intent) => {
    if (!intent?.ok) return intent ?? failure('RUNTIME_CLIENT_POLICY_FAILED');
    if (disposed) return failure('RUNTIME_CLIENT_CONTROLLER_DISPOSED');
    const submitted = port.submit(intent.value);
    if (!submitted.ok) return submitted;
    const receipt = submitted.value?.receipt;
    const accepted = ['accepted', 'retry'].includes(submitted.value?.kind)
      && receipt?.status === 'accepted' && receipt.reasonCode === 'ACCEPTED';
    if (!accepted) {
      return { ok: true, value: { kind: 'stopped', receipt: submitted.value } };
    }
    const after = typeof port.latest === 'function' ? port.latest() : port.query();
    if (!after.ok) return after;
    const queued = actionable(after.value) ? scheduleNext() : false;
    return { ok: true, value: {
      kind: 'submitted', commandId, receipt: submitted.value,
      query: after.value, scheduled: queued
    } };
  };

  // the decision of a policy that answered with a Promise is in: it is for the position it was made for, and only if the match is still there
  const resume = (before, commandId, viewerSeat, intent) => {
    let result;
    try {
      deciding = false;
      if (disposed) return;
      const current = port.query();
      if (!current.ok) result = current;
      else if (current.value.status.revision !== before.status.revision || !actionable(current.value)) {
        // the position moved on while the CPU thought: its answer is not for this one, and it decides again if it still has to
        result = { ok: true, value: { kind: 'stale', query: current.value, scheduled: actionable(current.value) ? scheduleNext() : false } };
      } else result = conclude(before, commandId, viewerSeat, intent);
    } catch (error) {
      result = failure(error?.code ?? 'RUNTIME_CLIENT_THROW');
    } finally { running = false; }
    settled?.(result);
  };

  const step = () => {
    if (disposed) return failure('RUNTIME_CLIENT_CONTROLLER_DISPOSED');
    if (running) return deciding ? { ok: true, value: { kind: 'thinking' } } : failure('RUNTIME_CLIENT_CONTROLLER_BUSY');
    running = true;
    let later = false;
    try {
      const before = port.query();
      if (!before.ok) return before;
      if (!actionable(before.value)) return { ok: true, value: { kind: 'idle', query: before.value } };
      const viewerSeat = before.value.status.viewerSeat;
      const commandId = `client:${viewerSeat}:${before.value.status.revision}:${++serial}`;
      const intent = policy(before.value, commandId, input => {
        if (disposed) return failure('RUNTIME_CLIENT_CONTROLLER_DISPOSED');
        return typeof port.queryAction === 'function' ? port.queryAction(input)
          : failure('ACTION_PLANNING_UNAVAILABLE');
      }, lookahead);
      if (intent !== null && typeof intent === 'object' && typeof intent.then === 'function') {
        later = true;
        deciding = true;
        intent.then(answer => resume(before.value, commandId, viewerSeat, answer), () => resume(before.value, commandId, viewerSeat, failure('RUNTIME_CLIENT_POLICY_FAILED')));
        return { ok: true, value: { kind: 'thinking' } };
      }
      return conclude(before.value, commandId, viewerSeat, intent);
    } finally { if (!later) running = false; }
  };

  return { ok: true, value: Object.freeze({
    start() {
      if (disposed) return failure('RUNTIME_CLIENT_CONTROLLER_DISPOSED');
      return { ok: true, value: { kind: scheduleNext() ? 'scheduled' : 'idle' } };
    },
    step,
    dispose() {
      if (!disposed) {
        disposed = true;
        if (scheduled !== null) scheduler.cancel(scheduled);
        scheduled = null;
      }
      return { ok: true, value: null };
    }
  }) };
}
