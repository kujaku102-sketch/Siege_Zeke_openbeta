// The planner's answers a CPU that plans with queryAction may ask for, made on the main thread (where the match is) before the decision goes to the Worker, which cannot ask back while it
// thinks. A CPU of the learned family (zig/) asks, for one decision, for the first step of every entry that needs planning, and, for the move it plays, the step after the option it picked
// of a request that has one single pick (zig/<line>/candidates.mjs planEntry / completeCandidate). This answers every such call: the first step of each entry, and the next step for every
// option of a single-pick request. A call that is not here is not answered (worker/core.js throws OracleMiss; tests/cpu-worker.test.js checks that no match makes one).
import { planKey } from './protocol.js';

const isSinglePick = (request) => request?.constraints?.kind === 'pick' && request.constraints.minimum === 1 && request.constraints.maximum === 1
  && (request.constraints.groups ?? []).length === 0 && Array.isArray(request.options) && request.options.length > 0;

export function planAnswers(query, queryAction) {
  const answers = {};
  if (typeof queryAction !== 'function') return answers;
  const expectedRevision = query.status.revision;
  for (const entry of query.legalActions) {
    if (entry.kind !== 'intent') continue;
    const first = { expectedRevision, actionId: entry.actionId, selections: [] };
    const planned = queryAction(first);
    answers[planKey(first)] = planned;
    if (!planned.ok || planned.value.completion) continue;
    const requests = planned.value.selectionRequests ?? [];
    if (requests.length !== 1 || !isSinglePick(requests[0])) continue;
    for (const option of requests[0].options) {
      const next = { expectedRevision, actionId: entry.actionId, selections: [{ requestId: requests[0].requestId, optionIds: [option.optionId], allocation: [] }] };
      answers[planKey(next)] = queryAction(next);
    }
  }
  return answers;
}
