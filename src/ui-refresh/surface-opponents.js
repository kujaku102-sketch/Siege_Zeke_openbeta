import { createRuntimeClientController } from '../adapters/runtime-client-controller.js';
import { createCpu } from '../cpu/index.js';
import { createTutorialOpponentController } from '../adapters/tutorial-opponent-controller.js';

// The other side of a mounted match: the AI seat and the tutorial opponent.
// Their steps are paced after the current motion and redraw the match when done.
// Returns a failed result, untouched, when either controller cannot be created.
// cpuChoice: { cpuId, storage, allowStale, onSwitch, onThinking } for a CPU match (the CPU chosen by name, src/cpu); none plays the
// simple CPU. onSwitch hears every switch to a lighter CPU, also one made before the first move (the choice not loaded,
// not offered for these rules, or too slow on this device before). onThinking hears when the CPU starts a decision and when it has
// made it ({ phase: 'start' | 'end', cpuId, seatId, commandId, via, ms, capped, failed }: src/cpu/index.js), and `cpuThinking()` of the
// result says whether one is under way. A CPU that thinks in a Worker makes its decision while the screen goes on; the move is
// played, and the match drawn again, when it is made. The AI seat's controller is given
// session.lookahead(seat), which a CPU that reads ahead needs; the tutorial opponent stays the simple CPU.
export function createSurfaceOpponents({ session, scope, aiSeat, ui, paced, cancelPaced, current, onError, render, cpuChoice = null }) {
  let cpu = null;
  let cpuPlayer = null;
  let tutorialCpu = null;
  let cpuWake = null;
  let failedCpuWake = null;
  if (aiSeat !== null) {
    const port = session.port(aiSeat);
    if (!port.ok) return port;
    const made = createCpu({ cpuId: cpuChoice?.cpuId, matchId: scope.matchId, seatId: aiSeat, storage: cpuChoice?.storage ?? null,
      allowStale: Boolean(cpuChoice?.allowStale), onSwitch: cpuChoice?.onSwitch ?? null });
    if (!made.ok) return made;
    cpuPlayer = made.value;
    if (typeof cpuChoice?.onThinking === 'function') cpuPlayer.onThinking(cpuChoice.onThinking);
    // Said once the match is mounted (the notice redraws the shell).
    for (const record of cpuPlayer.switches()) setTimeout(() => cpuChoice?.onSwitch?.(record), 0);
    // The reader's states for a CPU that reads ahead (beatZIG); without them it plays as lightZIG ('no-lookahead').
    const lookahead = session.lookahead?.(aiSeat);
    // what a step came to: a refused move stops the CPU; the match is drawn again
    const heard = result => {
      if (!result?.ok || result.value?.kind === 'stopped') {
        failedCpuWake = cpuWake;
        onError(result?.error?.code ?? result?.value?.receipt?.receipt?.reasonCode ?? 'RUNTIME_CLIENT_STOPPED');
      }
      render(ui.read());
    };
    const controller = createRuntimeClientController({ port: port.value, policy: cpuPlayer.policy,
      ...(lookahead?.ok ? { lookahead: lookahead.value } : {}),
      // a decision that was still being thought out when its step returned (a CPU in a Worker) ends here, in the same way
      settled: result => { if (current()) heard(result); },
      scheduler:{ schedule: task => paced(() => {
        if (!current()) return;
        let result;
        try { result = task(); }
        catch (error) { result = { ok: false, error: { code: error?.code ?? 'RUNTIME_CLIENT_THROW' } }; }
        heard(result);
        return result;
      }, 420), cancel: cancelPaced } });
    if (!controller.ok) return controller;
    cpu = controller.value;
  }
  if (session.tutorial().ok) {
    const opponent = createTutorialOpponentController({session,seatId:scope.seatIds[1],scheduler:{
      schedule:task => paced(() => { if (!current()) return; let result;
        try { result = task(); }
        catch (error) { result = { ok:false,error:{code:error?.code ?? 'TUTORIAL_OPPONENT_THROW'} }; }
        if (!result?.ok && result?.error?.code !== 'TUTORIAL_OPPONENT_IDLE') onError(result?.error?.code ?? 'TUTORIAL_OPPONENT_FAILED');
        render(ui.read()); return result; },420),cancel:cancelPaced
    }});
    if (!opponent.ok) return opponent;
    tutorialCpu = opponent.value;
  }
  // The AI is woken once per distinct game position it may have to answer.
  const wakeKey = value => value ? [scope.matchId, scope.sessionGeneration, value.model.match.mode,
    value.sync?.modeEpoch ?? 0, value.model.match.revision, value.model.match.activeSeat,
    value.model.match.progress, value.model.requiredInput?.choiceId ?? 'none',
    value.model.requiredInput?.actorSeat ?? 'none', value.model.requiredInput?.canAnswer ?? 'none'].join(':') : null;
  return { ok: true, value: Object.freeze({
    startCpu(latest) {
      const wake = wakeKey(latest);
      if (!cpu || !wake || wake === cpuWake || wake === failedCpuWake) return;
      const started = cpu.start();
      if (!started.ok) { failedCpuWake = wake; onError(started.error.code); return; }
      cpuWake = wake;
    },
    startTutorial() { tutorialCpu?.start(); },
    startAi() { return cpu?.start() ?? { ok: true, value: { kind: 'idle' } }; },
    // The CPU's timing for the match log (createCpu().stats()), or null with no CPU seat.
    cpuStats() { return cpuPlayer?.stats() ?? null; },
    // Is the CPU in the middle of a decision? (for a screen that shows it is thinking; the same is told as it happens to cpuChoice.onThinking)
    cpuThinking() { return cpuPlayer?.thinking() ?? false; },
    dispose() { cpu?.dispose(); tutorialCpu?.dispose(); cpuPlayer?.dispose(); }
  }) };
}
