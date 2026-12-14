// The side of a CPU's decision that runs away from the main thread (a Worker; cpu-worker.js is its entry, and tests run this same file over a thread or in the same process). It holds the
// CPUs' own memory (one per session, seat and CPU) and plays their decisions from the messages the main thread sends (protocol.js). It does not know the match: what a CPU is given is the
// query, the planner's answers and the game's own CPU's answer that were made for it, and the re-drawn states of the lookahead (lookahead/decide.js); the main thread made all of that
// from what the seat sees, and nothing in a message is the real match (a state of the lookahead has what the seat cannot see re-drawn).
import { decide, LookaheadDeadline } from '../lookahead/decide.js';
import { runtimeRng } from '../../game/core/shared.js';
import { planKey } from './protocol.js';

class OracleMiss extends Error {
  constructor(input) { super('worker: the planner was asked for a call that was not prepared'); this.name = 'OracleMiss'; this.input = input; }
}

const clock = () => globalThis.performance.now();

// loaders: { cpu id: () => import(its module) }
export function createWorkerCore({ loaders }) {
  const modules = new Map();     // cpu id -> its module's default export
  const instances = new Map();   // `${session}|${seat}|${cpu id}` -> the CPU's own memory (module.create())
  const moduleOf = async (cpuId) => {
    if (modules.has(cpuId)) return modules.get(cpuId);
    if (!Object.hasOwn(loaders, cpuId)) throw new Error(`worker: no code for ${cpuId}`);
    const module = (await loaders[cpuId]()).default;
    modules.set(cpuId, module);
    return module;
  };

  async function decideMessage(message) {
    const { id, session, cpuId, seatId, commandId, query, plan, baseline, sim, deadlineMs } = message;
    const module = await moduleOf(cpuId);
    const key = `${session}|${seatId}|${cpuId}`;
    if (!instances.has(key)) instances.set(key, module.create());
    const cpu = instances.get(key);
    const started = clock();
    const deadlineAt = typeof deadlineMs === 'number' ? started + deadlineMs : null;
    let baselineCalls = 0;
    const answers = plan ?? {};
    const view = {
      query, commandId, seatId,
      queryAction: (input) => {
        const key = planKey(input);
        if (!Object.hasOwn(answers, key)) throw new OracleMiss(input);
        return structuredClone(answers[key]);
      },
      baseline: () => { baselineCalls += 1; return structuredClone(baseline); }
    };
    if (sim) {
      let built = null;
      const worlds = sim.worlds;
      // a state's random generator is a function made from its runtimeContext (it does not travel)
      const world = (k) => {
        const state = worlds[k];
        if (state === undefined) throw new Error(`worker: re-drawn state ${k} was not sent`);
        if (state.rng === null && state.runtimeContext) state.rng = runtimeRng(state.runtimeContext);
        return state;
      };
      Object.defineProperty(view, 'sim', { enumerable: true, get() { return built ??= decide({ ...sim, world, reads: module.simReads ?? 'basic' }, { deadlineAt }); } });
    }
    try {
      const result = cpu.choose(view);
      return { id, type: 'decided', result, baselineCalls, elapsedMs: clock() - started };
    } catch (error) {
      if (error instanceof LookaheadDeadline) return { id, type: 'deadline', elapsedMs: clock() - started, baselineCalls };
      if (error instanceof OracleMiss) return { id, type: 'miss', input: error.input };
      return { id, type: 'error', message: String(error?.message ?? error) };
    }
  }

  return {
    async handle(message) {
      try {
        if (message.type === 'load') { await moduleOf(message.cpuId); return { id: message.id, type: 'loaded', cpuId: message.cpuId }; }
        if (message.type === 'drop') {
          for (const key of [...instances.keys()]) if (key.startsWith(`${message.session}|`) && (message.cpuId === undefined || key.endsWith(`|${message.cpuId}`))) instances.delete(key);
          return { id: message.id, type: 'dropped' };
        }
        if (message.type === 'decide') return await decideMessage(message);
        return { id: message.id, type: 'error', message: `worker: unknown message ${message.type}` };
      } catch (error) {
        return { id: message.id, type: 'error', message: String(error?.message ?? error) };
      }
    }
  };
}
