// What passes between the main thread and the Worker that plays a CPU's decisions (src/cpu/worker). Everything in a message is plain data (structured clone); nothing in it is the match.
//
// main -> worker
//   { id, type: 'load', cpuId }                                  load a CPU's code (so that its first decision does not wait for it)
//   { id, type: 'decide', session, cpuId, seatId, commandId,
//     query,        the seat's own query (what it sees)
//     plan,         { key of a planner call: the planner's answer }, the calls a CPU that plans with queryAction may make (oracle.js)
//     baseline,     the game's own CPU's answer for this position, the one view.baseline() returns (it is made on the main thread, where the simple CPU's memory is: simple-ai-policy.js)
//     sim,          the re-drawn states and names of a CPU that reads ahead (lookahead/host.js `transfer`), or null
//     deadlineMs }  the time this decision may take (null: no limit)
//   { id, type: 'drop', session, cpuId }                         forget a CPU's memory (it is no longer playing)
// worker -> main
//   { id, type: 'loaded', cpuId }
//   { id, type: 'decided', result, baselineCalls, elapsedMs }    result: the CPU's own answer ({ ok, value: { commandId, expectedRevision, action } } or a failure)
//   { id, type: 'deadline', elapsedMs, baselineCalls }           the time was over: no answer
//   { id, type: 'miss', input }                                  the CPU asked the planner for something that was not prepared: no answer, and a bug to be fixed in oracle.js
//   { id, type: 'error', message }                               the CPU threw
//   { type: 'ready' }                                            the Worker has started
export const PROTOCOL_VERSION = 1;

// a key for a planner call that does not depend on the order the fields were written in
const sorted = (value) => Array.isArray(value) ? value.map(sorted)
  : value !== null && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value;
export const planKey = (input) => JSON.stringify(sorted(input));
