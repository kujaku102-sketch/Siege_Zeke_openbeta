import { createMatchUiController, flow, isThenable } from '../adapters/match-ui-controller.js';
import { runtimeGameHtml, runtimeGameRegions, tutorialTriesPlay, handCard, blockMessage } from './runtime-read-view.js';
import { patchHtml } from './dom-patch.js';
import { isBoardPick, isSinglePick, stackTargets } from './choice-read-view.js';
import { validSelectionAnswer } from '../game/runtime/selection-contract.js';
import { selectionStage } from '../adapters/selection-stage.js';
import { syncResultFx } from './result-fx.js';
import { DEFAULT_RENDER_QUALITY } from './wireframe/render-resolution.js';
import { attachHandDock } from './wireframe/hand-dock.js';
import { createSurfaceTimers } from './surface-timers.js';
import { createSurfaceLayout } from './surface-layout.js';
import { patchRegion, syncInteractionClasses, localRegionKeys, createLogSync } from './surface-regions.js';
import { syncSeatAvatars } from './seat-avatars.js';
import { splitGuidePages } from './guide-pages.js';
import { createGuideLineCounter } from './guide.js';
import { guideLayout } from './guide-band.js';
import { createSurfaceScenes } from './surface-scenes.js';
import { createSurfaceFx } from './surface-fx.js';
import { routeClick } from './surface-clicks.js';
import { createSurfaceOpponents } from './surface-opponents.js';
import { attachSurfacePointer } from './surface-pointer.js';
import { createHandDrag } from './hand-drag.js';
import { createOpeningInput } from './surface-opening.js';
import { attachSelectionPeek } from './selection-peek.js';
import { attachCountPeek } from './count-peek.js';
import { attachDetailScroll } from './detail-scroll.js';
import { attachRowScroll } from '../ui/row-scroll.js';
import { centerIncidentStrip } from './user-detail-view.js';
import { syncPickBadges, syncTutorialHint } from './wireframe/board-view.js';
import { currentTutorialHint } from '../data/tutorial-hint.js';
import { TUTORIAL_STEP_GUARDS } from '../adapters/tutorial-mode-controller.js';
import { noticeText } from './notice-text.js';
import { createThinkingShow } from './cpu-thinking.js';

// While the guide speaks a region waits, all but the gear: the menu, and leaving the tutorial from it, stay at
// hand at any time (文豪, 2026-10-30). Everything beside the gear's way up to the region is locked instead.
const GUIDE_LOCK_KEEP = '[data-runtime-menu]';
export function lockRegion(host, locked) {
  for (const node of host.querySelectorAll('[inert]')) node.inert = false;
  const keep = locked ? host.querySelector(GUIDE_LOCK_KEEP) : null;
  host.inert = locked && !keep;
  for (let node = keep; node && node !== host; node = node.parentElement)
    for (const sibling of node.parentElement.children) if (sibling !== node) sibling.inert = true;
}

// One delegated input surface, one session. This module cannot reach the engine
// and has no legacy fallback. Host owns title/deck/settings and session changes.
// It wires the parts together; each surface-*.js module owns one concern.
export function mountRuntimeMatch({ root, session, viewerSeat, view = 'pc', aiSeat = null,
  onTitle = () => {}, onRematch = () => {}, onMenu = null, onError = () => {},
  onTutorialSkip = () => {}, onToMenu = () => {}, onSaveLog = () => {}, onNoticeClear = () => {}, effectsEnabled = false, tapDetails = false, boardStyle = 'wireframe', renderQuality = DEFAULT_RENDER_QUALITY, lowGpu = false, onContextLost = () => {}, online = null, avatars = null, cpu = null }) {
  const created = createMatchUiController({ session, viewerSeat });
  if (!created.ok) return created;
  const ui = created.value;
  const lifetime = new AbortController();
  let disposed = false;
  let latest = null;
  let suppressedPointerId = null;
  let handDock = null;
  let handRequestId = null;
  // Only hand-card options keep the hand up while a request is open.
  const requestUsesHand = value => {
    const hand = value?.model.seats.find(seat => seat.seatId === value.model.match.viewerSeat)?.hand.cards;
    const refs = new Set((Array.isArray(hand) ? hand : []).map(card => card.cardRef));
    return Boolean(value?.request?.options.some(option => refs.has(option.cardRef)));
  };
  let renderScope = null;
  let regionKeys = new Map();
  let opponents = null;
  // The opening screen's marks and moments (surface-opening.js), made once the surface can act.
  let opening = null;
  const scope = session.scope();
  const current = () => !disposed && session.scope().matchId === scope.matchId && session.scope().sessionGeneration === scope.sessionGeneration;
  // 「考え中」 by the opponent, for a CPU decision that has taken long (cpu-thinking.js); shown by the root's data-cpu-thinking
  const thinking = createThinkingShow({ show: on => { if (!disposed) root.toggleAttribute('data-cpu-thinking', on); } });
  // A notice raised by a press in a tutorial stays while the player is on that step and clears once the
  // guide moves past it (a refused move can be retried; a passed step leaves no stale reason behind).
  let noticeStep = null;
  const tutorialIndex = () => { const tutorial = session.tutorial(); return tutorial.ok ? tutorial.value.flow.index : null; };
  const reportError = code => { noticeStep = tutorialIndex(); matchNotice = noticeStep === null; onError(code); };
  // A match's notice goes once the player's next move goes through (文豪, 2026-11-03, M6; main.js clears it after 3 s too).
  let matchNotice = false;
  // A move the tutorial refused with a reason of its own: the guide says why, so no notice says it again
  // (文豪, 2026-11-03, D2/D4).
  const guideSaysWhy = code => { const tutorial = session.tutorial(); return String(code).startsWith('TUTORIAL_') && tutorial.ok && Boolean(tutorial.value.flow.error); };
  // The card a refused move was made with (the plan's, else the one picked) shakes where it stands, in the hand or on
  // the board, as a refused drop's ghost does; a code the player is not told about moves nothing.
  const shakeRefused = code => {
    const ref = latest?.preview?.sourceRef ?? latest?.model.ui.selectedCardRef;
    if (!ref || noticeText(code) === null) return;
    for (const node of root.querySelectorAll(`:is(.r2-hand .card,.r2-board .card,.wire-board .wf-slot)[data-card-ref="${ref}"]`)) {
      node.classList.remove('live-refused'); void node.getBoundingClientRect(); node.classList.add('live-refused');
    }
  };
  // A line the surface adds under the guide's text for one step (the reason a tried play failed).
  let tutorialNote = null;
  const noteTutorial = text => { const index = tutorialIndex(); tutorialNote = index === null ? null : { index, text }; };
  // Guide pages (guide-pages.js): one per 「」 of the script, each with how much taller than a third of the screen
  // its frame must be on this screen (paginateGuide), turned by [次へ]/[戻る] or the arrow keys. Until the last page
  // of a step its highlights stay off and the match does not take input.
  let guidePaging = { key: null, pages: null }, guidePage = { step: null, index: 0 }, guidePageShown = null, fontEpoch = 0;
  const pageStep = flow => `${flow.tutorialId}:${flow.complete ? 'done' : flow.introComplete ? flow.index : 'intro:' + flow.introIndex}`;
  const pageFor = value => {
    const presentation = value.presentation;
    if (!presentation || presentation.parts) return null;
    const step = pageStep(value.flow);
    if (guidePage.step !== step) guidePage = { step, index: 0 };
    const pages = guidePaging.key?.startsWith(`${presentation.text}\u0000`) ? guidePaging.pages : null;
    if (!pages) return { index: 0, count: 1, text: presentation.text, last: false, pending: true };
    const index = Math.min(guidePage.index, pages.length - 1);
    return { index, count: pages.length, text: pages[index].text, last: index === pages.length - 1, pending: false };
  };
  // While the guide speaks the match takes no input (文豪, 2026-10-28). A tap on its line does what [次へ] would; on a
  // step that asks for a move, where there is none, it puts the guide away until the next step or a refused move.
  let guideAway = null;
  // A line only to read tucked by its [▾ 隠す] (文豪, 2026-11-07, セリフ退避): only the speaker's tab shows, the match
  // still waits, and the tab brings the line back on the page it was on. The step it was tucked on.
  let guideTucked = null;
  // A hint-only step brought back by its tab shows its hint as a line, until it is put away again. The step.
  let guideRecalled = null;
  // The closing line read (its [次へ]), the guide leaves and the end screen comes up (文豪, 2026-11-01).
  let tutorialEnded = false;
  const endTutorial = () => { tutorialEnded = true; const read = ui.read(); if (read.ok) render(read); };
  const guideReason = value => value.flow.error || (tutorialNote?.index === value.flow.index ? tutorialNote.text : '') || '';
  // A step marked hintOnly (tutorial-script.js) repeats the line before it: the guide does not say it again, only the
  // hint (文豪, 2026-11-03, 案の6). It starts put away with the hint on the board; a refused move brings it back with
  // the hint as its line and the reason under it.
  const hintOnly = value => Boolean(value.presentation?.hintOnly) && value.flow.introComplete && !value.flow.complete;
  const guideTutorial = () => {
    const tutorial = session.tutorial();
    if (!tutorial.ok || !hintOnly(tutorial.value)) return tutorial;
    const text = currentTutorialHint(tutorial.value.flow, TUTORIAL_STEP_GUARDS);
    return { ok: true, value: { ...tutorial.value, presentation: { ...tutorial.value.presentation, text, parts: undefined } } };
  };
  const tutorialView = () => {
    const tutorial = guideTutorial();
    if (!tutorial.ok) { guidePageShown = null; return tutorial; }
    const page = pageFor(tutorial.value);
    guidePageShown = page;
    const note = tutorialNote?.index === tutorial.value.flow.index ? { note: tutorialNote.text } : {};
    if (guideAway && guideAway.step !== pageStep(tutorial.value.flow)) guideAway = null;
    const step = pageStep(tutorial.value.flow);
    if (guideTucked !== null && guideTucked !== step) guideTucked = null;
    if (guideRecalled !== null && guideRecalled !== step) guideRecalled = null;
    const reason = guideReason(tutorial.value);
    const away = guideAway?.reason === reason || hintOnly(tutorial.value) && !reason && guideRecalled !== step ? { away: true } : {};
    const tucked = guideTucked === step && !away.away ? { tucked: true } : {};
    const ended = tutorialEnded && tutorial.value.flow.complete ? { ended: true } : {};
    // While the opponent's script plays, the next step's line waits until it is done (文豪, 2026-11-03, X1).
    const waiting = tutorial.value.opponentScript && !tutorial.value.flow.complete ? { waiting: true } : {};
    return { ok: true, value: { ...tutorial.value, ...note, ...(page ? { page } : {}), ...away, ...tucked, ...ended, ...waiting } };
  };
  // [▾ 隠す] on a line only to read: the line steps aside, the match still waits on it.
  const tuckGuide = () => {
    const tutorial = session.tutorial();
    if (!tutorial.ok || tutorial.value.flow.complete) return;
    guideTucked = pageStep(tutorial.value.flow);
    render(ui.read());
  };
  // The speaker's tab: the line put away or tucked comes back on the page it left (a move's step, its last page; the
  // match waits again until it is put away). A hint-only step shows its hint as the line.
  const recallGuide = () => {
    const tutorial = session.tutorial();
    if (!tutorial.ok) return;
    const step = pageStep(tutorial.value.flow);
    guideTucked = null;
    if (guideAway?.step === step) guideAway = null;
    if (hintOnly(tutorial.value)) guideRecalled = step;
    render(ui.read());
  };
  const tapGuide = () => {
    const tutorial = session.tutorial();
    if (!tutorial.ok || tutorial.value.flow.complete || guidePageShown?.pending) return;
    // A step that points at a button to press is a move even where the script moves on by [次へ] (the blocked play
    // tried): past its pages, the tap puts the guide away.
    const press = tutorial.value.presentation?.focus?.some(focus => focus.kind === 'button');
    const forward = root.querySelector(press ? '.live-guide [data-runtime-guide-next]' : '.live-guide :is([data-runtime-guide-next],[data-runtime-tutorial-next])');
    if (forward) { forward.click(); return; }
    guideAway = { step: pageStep(tutorial.value.flow), reason: guideReason(tutorial.value) };
    // Only redrawn: act() would confirm again a refused plan left on its confirm bar, and bring the guide back.
    render(ui.read());
  };
  // 文豪 (2026-11-02): 「セリフを次に移る動作、画面の設定ボタン以外を押したら進むようにしよう」. On a line only to read (its
  // [次へ] showing: the greeting, an advance step, the closing line), a tap anywhere but a button (the gear among them) does
  // what a tap on the line does. A step that asks for a move, and a choice left open, keep their own taps.
  const tapAnywhere = event => {
    if (!root.querySelector('.live-guide') || event.target.closest?.('button')) return false;
    const tutorial = session.tutorial(), presentation = tutorial.ok ? tutorial.value.presentation : null;
    const reading = tutorial.ok && (tutorial.value.flow.complete || presentation?.intro || presentation?.expect?.type === 'advance' && !presentation.expect.press);
    if (!reading || latest?.request || latest?.plan) return false;
    tapGuide();
    return true;
  };
  // A step that asks the player to press something to see it (expect.press in tutorial-script.js: the info button,
  // an ability badge, a card's detail) moves on once that is open; the next line waits until it is closed.
  const PRESS_OPEN = {
    'info-button': () => root.hasAttribute('data-count-peek'),
    'ability-badge': cardId => Boolean(root.querySelector(`.r2-detail[data-card-id="${cardId}"] [data-ability-help][aria-expanded="true"]`)),
    'card-detail': cardId => Boolean(root.querySelector(`.r2-detail[data-card-id="${cardId}"]`)),
    // The card's attack is chosen and its target choice is open (red: Atto's 『攻撃』, 文豪, 2026-11-03, 案の8).
    'attack-choice': cardId => latest?.request?.presentationKey === 'attack-target'
      && latest.model.seats.flatMap(seat => [...seat.front.cards, ...seat.back.cards]).find(card => card.cardRef === latest.preview?.sourceRef)?.definition?.id === cardId
  };
  const anyOpen = () => root.hasAttribute('data-count-peek') || Boolean(root.querySelector('.r2-detail,[data-ability-help][aria-expanded="true"]'));
  const watchPress = () => {
    if (disposed) return;
    const tutorial = session.tutorial(), expect = tutorial.ok && !tutorial.value.flow.complete ? tutorial.value.presentation?.expect : null;
    if (expect?.press && guideAway && PRESS_OPEN[expect.press]?.(expect.cardId)) {
      const next = session.advanceTutorial();
      if (!next.ok) { if (next.error.code !== 'TUTORIAL_OPPONENT_TURN') reportError(next.error.code); return; }
      guideAway = { step: pageStep(session.tutorial().value.flow), reason: '', hold: true };
      render(ui.read());
    } else if (guideAway?.hold && !anyOpen()) { guideAway = null; render(ui.read()); }
  };
  // A line about an ability (a badge in its focus, nothing asked to press) opens the card's detail itself: the board
  // draws no badges, the detail does, highlighted. It is closed again when the step moves on, if still the one opened.
  let guideDetail = null;
  const showBadge = () => {
    if (disposed || !latest) return;
    const tutorial = session.tutorial(), presentation = tutorial.ok && !tutorial.value.flow.complete && !tutorial.value.opponentScript ? tutorial.value.presentation : null;
    const step = tutorial.ok ? pageStep(tutorial.value.flow) : null;
    if (guideDetail && guideDetail.step !== step) {
      const open = latest.model.ui.detailCardRef === guideDetail.cardRef;
      guideDetail = null;
      if (open) { render(ui.closeDetail()); return; }
    }
    const badge = !presentation?.expect?.press && presentation?.focus?.find(focus => focus.kind === 'ui' && focus.target === 'ability-badge');
    if (!badge || guideDetail) return;
    const seat = latest.model.seats.find(item => item.seatId === scope.seatIds[0]);
    const card = ['front', 'back'].flatMap(zone => seat?.[zone].cards ?? []).find(item => !item.faceDown && item.definition.id === badge.cardId);
    if (!card) return;
    guideDetail = { step, cardRef: card.cardRef };
    if (latest.model.ui.detailCardRef !== card.cardRef) render(ui.showDetail(card.cardRef));
  };
  const paginateGuide = guide => {
    const tutorial = guideTutorial(), presentation = tutorial.ok ? tutorial.value.presentation : null;
    if (!presentation || presentation.parts) return;
    const counter = createGuideLineCounter(guide);
    if (!counter) return;
    try {
      const html = root.ownerDocument.documentElement, viewport = { width: html.clientWidth, height: html.clientHeight };
      const key = `${presentation.text}\u0000${counter.width}\u0000${viewport.height}\u0000${fontEpoch}`;
      if (guidePaging.key === key) return;
      const base = guideLayout('bottom', viewport).frame.height;
      guidePaging = { key, lineHeight: counter.lineHeight, pages: splitGuidePages(presentation.text).map(page => { const need = counter.frameHeight(page.text); return { ...page, need, grow: Math.max(0, need - base) }; }) };
      schedule(() => { if (!disposed) render(ui.read()); }, 0);
    } finally { counter.dispose(); }
  };
  // How much the frame grows (px): for the page shown, and for the step's tallest page (the band is chosen for it).
  // fit: the height the step's tallest page needs, for a frame cut to its line (null until the pages are counted); its
  // spare line for a refused move's reason only while a reason is shown.
  const guideGrow = () => {
    const pages = guidePageShown && !guidePageShown.pending ? guidePaging.pages : null;
    if (!pages) return { page: 0, step: 0, fit: null };
    const tutorial = session.tutorial(), spare = tutorial.ok && tutorial.value.flow.error ? 0 : guidePaging.lineHeight ?? 0;
    return { page: pages[guidePageShown.index]?.grow ?? 0, step: Math.max(0, ...pages.map(page => page.grow ?? 0)), fit: Math.max(0, ...pages.map(page => (page.need ?? 0) - spare)) || null };
  };
  const turnGuidePage = delta => {
    const shown = guidePageShown;
    if (!shown || shown.pending) return;
    const index = Math.max(0, Math.min(shown.count - 1, shown.index + delta));
    if (index === shown.index) return;
    const focused = root.ownerDocument.activeElement?.closest?.('.live-guide');
    guidePage = { ...guidePage, index };
    act(ui.read());
    // Keep the keyboard on the button pressed: back stays on [戻る] until the first page, otherwise [次へ].
    const forward = '.live-guide :is([data-runtime-guide-next],[data-runtime-tutorial-next],[data-runtime-tutorial-finish])';
    if (focused) (root.querySelector(delta < 0 && index > 0 ? '.live-guide [data-runtime-guide-prev]' : forward) ?? root.querySelector(forward))?.focus();
  };
  const fx = createSurfaceFx({ root, boardStyle });
  // The dice's answer counts as motion: the CPU's first step waits until it has been read (opening-view.js).
  const timers = createSurfaceTimers({ root, disposed: () => disposed, motionRemaining: () => Math.max(fx.remaining(), opening?.holdRemaining() ?? 0) });
  const { schedule } = timers;
  const surfaceLayout = createSurfaceLayout({ root, session, scope, boardStyle, latest: () => latest,
    requestFrame: timers.requestFrame, disposed: () => disposed,
    guideLastPage: () => !guidePageShown || guidePageShown.last, paginateGuide: guide => paginateGuide(guide),
    guideStep: () => guidePage.step, guideGrow: () => guideGrow() });
  const queueLayout = surfaceLayout.queue;
  const scenes = createSurfaceScenes({ root, boardStyle, renderQuality, latest: () => latest, lowGpu,
    onContextLost: () => { if (!disposed) onContextLost(); } });
  const log = createLogSync(root);
  // An answer still on its way (a remote port) is drawn when it comes; meanwhile the surface says it is waiting.
  const later = (result, then) => {
    root.classList.add('is-waiting');
    return result.then(value => { root.classList.remove('is-waiting'); return then(value); });
  };
  const render = result => {
    if (disposed) return;
    if (isThenable(result)) return later(result, render);
    // A second tap while one is out is refused by the controller; it is not a mistake to report.
    if (!result.ok && result.error.code === 'MATCH_UI_BUSY') return;
    // A move the tutorial refused is redrawn as it stands, so the guide shows why. The guide comes back on every
    // refusal, also when the reason is the one it gave before, and the match waits again.
    if (!result.ok) { shakeRefused(result.error.code); if (!guideSaysWhy(result.error.code)) reportError(result.error.code); if (String(result.error.code).startsWith('TUTORIAL_') && result.error.code !== 'TUTORIAL_DISPOSED') { guideAway = null; const read = ui.read(); if (read.ok) render(read); } return; }
    const next = result.value;
    // the match is over: 「考え中」 goes and does not come back
    if (next.model.match.finished || next.model.match.lockedOutcome) thinking.close();
    const tutorial = tutorialView();
    // online: null for a local match; for an online one, the room's end once it comes ({ result, reason }), else {}.
    const openingView = opening?.observe(next) ?? null;
    const presentation = { ...next, view, effectsEnabled, boardStyle, tutorial:tutorial.ok ? tutorial.value : null, online, opening: openingView };
    const nextScope = `${next.model.match.matchId}:${next.sync?.sessionGeneration ?? scope.sessionGeneration}:${next.model.match.viewerSeat}:${next.model.match.revision}:${next.sync?.modeEpoch ?? 0}:${view}:${effectsEnabled ? 1 : 0}`;
    // Decorative work (anchors, scenes, effects) may fail without stopping the match,
    // and its failure must not keep the events from being handed over: they would be
    // replayed and fail again on every later render.
    const decorate = (work, fallback) => {
      try { return work(); }
      catch (error) { console.debug('[decoration]', error); onError('RUNTIME_DECORATION_FAILED'); return fallback; }
    };
    const anchors = decorate(() => fx.capture(next, effectsEnabled, handDrag.flyOrigin()),
      { priorAnchors: new Map(), priorBoardAnchors: null, priorMotion: null });
    try {
      const shell = root.querySelector('.r2-runtime-view');
      const shellRebuilt = !shell || shell.dataset.layout !== (view === 'mobile' ? 'mobile' : 'desktop');
      const nextKeys = localRegionKeys({ ...next, online, opening: openingView },tutorial.ok ? tutorial.value : null);
      const changedLocal = [...nextKeys].filter(([name,key]) => regionKeys.get(name) !== key).map(([name]) => name);
      const runtimeChanged = renderScope !== nextScope;
      if (shellRebuilt) {
        patchHtml(root, runtimeGameHtml(next.model, presentation));
      } else {
        const regions = runtimeGameRegions(next.model, presentation, { includeRuntime: runtimeChanged, includeLocal: changedLocal });
        if (runtimeChanged) for (const name of ['board', 'console', 'hand', 'hand-toggle']) patchRegion(root, name, regions[name === 'hand-toggle' ? 'handToggle' : name]);
        for (const name of changedLocal) {
          patchRegion(root, name, regions[name]);
        }
        if (changedLocal.includes('profile')) centerIncidentStrip(root);
        root.querySelector('.r2-runtime-view').dataset.revision = String(next.model.match.revision);
      }
      if (JSON.stringify(latest?.zoneView) !== JSON.stringify(next.zoneView)) {
        const list=root.querySelector('.wf-drawer .admin-card-list');
        if(list)list.scrollTop=0;
      }
      log.sync(next,shellRebuilt);
      // While the guide speaks the match waits: past its pages, and on a move's step until a tap puts it away. A popup,
      // pick or detail left open when it comes back waits too (a phone tap on a card fell on a popup's button).
      const reading = Boolean(tutorial.ok && tutorial.value.presentation && !tutorial.value.away && !tutorial.value.ended);
      for (const name of ['board', 'console', 'hand', 'hand-toggle', 'popup', 'selection', 'detail', 'drawer']) { const host = root.querySelector(`[data-live-region="${name}"]`); if (host) lockRegion(host, reading); }
      root.querySelector('.r2-runtime-view')?.classList.toggle('tutorial-reading', reading);
      // Compat render mode: the guide drops its backdrop blur (heavy on WebKit) and keeps an opaque face.
      root.querySelector('.r2-runtime-view')?.classList.toggle('live-low-gpu', lowGpu);
      handDock?.sync();
      // A new request puts the hand away: a raised hand covers the lit slots and the confirm
      // bar. It can be raised again, and stays up while a hand-card pick is being made.
      const requestId = next.request?.requestId ?? null;
      if (requestId !== null && requestId !== handRequestId) handDock?.away();
      handRequestId = requestId;
      const geometryDirty = shellRebuilt || runtimeChanged
        || latest?.model.ui.handOpen !== next.model.ui.handOpen
        || changedLocal.some(name => ['drawer','detail','art','guide','popup','selection','result'].includes(name));
      if (runtimeChanged || changedLocal.includes('selection')) scenes.dropHover();
      latest = next;
      renderScope = nextScope;
      regionKeys = nextKeys;
      syncInteractionClasses(root, next);
      // An online match's pictures in the two circles (seat-avatars.js): { self, opponent } or null.
      syncSeatAvatars(root, avatars);
      syncPickBadges(root.querySelector('.wire-board'), next.model,
        next.request && isBoardPick(next.request, next.interactionRequest) ? stackTargets(next.request, next.interactionRequest) : [], 'マウント');
      // With the guide put away on a step that wants a move, the move stays written on the board (文豪, 2026-10-29);
      // it goes when the step moves on or the guide comes back.
      // A pick on the board says what to pick itself; the move's line waits until it is answered (文豪, 2026-11-03, D5),
      // but on a hint-only step the hint is all the guide says, so it stays.
      const boardPick = Boolean(root.querySelector('.board-pick-guide')) && !(tutorial.ok && hintOnly(tutorial.value));
      syncTutorialHint(root.querySelector('.wire-board'), tutorial.ok && tutorial.value.away && !boardPick ? currentTutorialHint(tutorial.value.flow, TUTORIAL_STEP_GUARDS) : '');
      if (tutorial.ok) { schedule(watchPress, 0); schedule(showBadge, 0); }
      decorate(() => scenes.sync(next, effectsEnabled, shellRebuilt || runtimeChanged));
      if (geometryDirty) queueLayout();
      decorate(() => syncResultFx(root,effectsEnabled && !lowGpu));
      decorate(() => fx.play(next, anchors, effectsEnabled));
      const ids = next.events.map(event => event.eventId);
      if (ids.length) {
        const acknowledged = ui.ackEvents(ids);
        if (!acknowledged.ok) onError(acknowledged.error.code);
      }
    } catch (error) {
      onError(error?.message ?? 'RUNTIME_RENDER_FAILED');
      return;
    }
    selectionPeek.hideIfDetached();
    if (noticeStep !== null && tutorial.ok && tutorial.value.flow.index > noticeStep) { noticeStep = null; onNoticeClear(); }
    if (matchNotice && next.events.some(event => event.type === 'action_committed' && event.actorSeat === next.model.match.viewerSeat)) { matchNotice = false; onNoticeClear(); }
    if (latest.eventReadError) onError(latest.eventReadError);
  };
  // A step that is already decided needs no confirm: a single pick (board or list,
  // draft or required choice) answers its request, and a finished plan is submitted.
  const settle = first => flow(function* () {
    let result = yield first;
    for (let step = 0; step < 8 && result.ok && (result.value.plan || result.value.request); step++) {
      const { plan, request, selection } = result.value;
      // An optional single pick is never decided by its empty starting answer.
      // A staged pick is decided once its last group has a pick.
      const stage = request && selectionStage(request, selection);
      const decided = request ? (stage ? stage.index === stage.total : isSinglePick(request) && selection?.optionIds?.length === 1)
        && validSelectionAnswer(request, selection)
        : Boolean(plan.completion);
      if (!decided) break;
      result = yield ui.confirm();
    }
    return result;
  }());
  const acted = result => {
    render(result);
    if (!disposed && result.ok) opponents?.startCpu(latest);
    if (!disposed && result.ok) opponents?.startTutorial();
  };
  const act = result => {
    const settled = settle(result);
    return isThenable(settled) ? later(settled, acted) : acted(settled);
  };
  const listener = (type, handler) => root.addEventListener(type, handler, { signal: lifetime.signal });
  // Both boards raise the hand the same way; only the look differs.
  handDock = attachHandDock(root, {
    busy: () => requestUsesHand(latest), changed: queueLayout
  });
  // 文豪 (2026-11-02, #4): the play a step asks to try (the red symbol step), dropped on the board instead of pressed in its
  // popup, moves the step on once, the reason in the guide, as the popup's button does (surface-clicks.js, data-tutorial-try).
  // The guide says why, so the board's dialog does not (文豪, 2026-11-03, D1): true tells the drag it was answered.
  const triesPlay = card => { const tutorial = session.tutorial(); return tutorial.ok && tutorialTriesPlay(tutorial.value, card); };
  const onDropRefused = (block, cardRef) => {
    const card = latest && handCard(latest.model, cardRef);
    if (!block.code || !card || !triesPlay(card)) return false;
    const next = session.advanceTutorial();
    if (!next.ok) { reportError(next.error.code); return false; }
    noteTutorial(blockMessage(block));
    act(ui.read());
    return true;
  };
  const handDrag = createHandDrag({ root, ui, act, latest: () => latest, schedule, onReject: onDropRefused, held: () => opening?.holdRemaining() > 0 });
  opening = createOpeningInput({ root, ui, act, latest: () => latest, schedule, motion: () => effectsEnabled && !lowGpu });
  const clicks = { ui, act, session, boardStyle, latest: () => latest, tapDetails: () => tapDetails, opening: () => opening,
    onTitle, onTutorialSkip, onToMenu, onSaveLog, endTutorial, onRematch, onMenu, onError: reportError, noteTutorial, turnGuidePage, tapGuide, tapAnywhere, tuckGuide, recallGuide };
  listener('click', event => {
    if (disposed || event.target.closest('[data-ability-help]')) return;
    // While the dice's answer shows, the match takes no move yet; online, the other side waits the same way.
    if (opening?.holdRemaining() > 0 && event.target.closest('[data-live-region="board"],[data-live-region="console"],[data-live-region="hand"]')) return;
    if (suppressedPointerId !== null) {
      if (event.pointerId === undefined || event.pointerId === suppressedPointerId) {
        suppressedPointerId = null;
        return;
      }
    }
    return routeClick(event, clicks);
  });
  listener('input', event => {
    if (event.target.hasAttribute('data-allocation-option')) act(ui.setAmount(
      event.target.dataset.allocationOption, Number(event.target.value)
    ));
  });
  const selectionPeek = attachSelectionPeek({ root, listener });
  attachCountPeek({ root, listener, signal: lifetime.signal, changed: () => watchPress() });
  // An ability badge opens its help outside the match's own clicks (ability-help.js): looked at after every click.
  root.ownerDocument?.addEventListener?.('click', () => schedule(watchPress, 0), { capture: true, signal: lifetime.signal });
  attachDetailScroll({ root, signal: lifetime.signal });
  // The hand and the profile's strip move sideways under a plain wheel; a mouse drag on the hand stays the card's pull.
  attachRowScroll(root, { selector: '.r2-hand-scroll,.ud-strip', signal: lifetime.signal });
  const pointer = attachSurfacePointer({ root, listener, ui, act, render, latest: () => latest,
    schedule, cancel: timers.cancel, handDrag, handDock: () => handDock, selectionPeek, scenes, queueLayout,
    suppress: pointerId => { suppressedPointerId = pointerId; } });
  // Escape closes what stands in front, one thing a press, in the order they stack: the card's picture, the log,
  // the user's ability or profile, the menu, then a choice steps back (a pick, a draft), then the zone reference,
  // the picked card's popup, and last the card detail. The page hands it over too when the focus is on no control
  // of the match (main.js): a tap on the log's text or the bare board leaves it on <body>.
  const escape = () => {
    const value = latest;
    if (!value) return;
    const shown = value.model.ui;
    if (value.artRef) return act(ui.closeArt());
    if (shown.logOpen) return act(ui.toggleLog());
    if (value.uniqueSeat) return act(ui.closeUnique());
    if (value.profileSeat) return act(ui.closeProfile());
    if (shown.menuOpen) return act(ui.toggleMenu());
    if (value.request && !value.collapsed) return act(ui.back());
    if (value.zoneView) return act(ui.closeZone());
    if (shown.selectedCardRef || value.plan) return act(ui.back());
    if (shown.detailCardRef) return act(ui.closeDetail());
    return act(ui.back());
  };
  listener('keydown', event => {
    if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && event.target.closest?.('.live-guide')) {
      event.preventDefault(); turnGuidePage(event.key === 'ArrowRight' ? 1 : -1); return;
    }
    // The keyboard's tap on the line.
    if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('.live-guide-text')) {
      event.preventDefault(); tapGuide(); return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('[data-wire-hit]')) {
      event.preventDefault(); event.target.dispatchEvent(new MouseEvent('click',{bubbles:true})); return;
    }
    if (event.key === 'Escape') escape();
  });
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(queueLayout) : null;
  observer?.observe(root);
  // Anchors move when a scrolled list, an image or a font settles; all of them share the one queued layout.
  const inScroller = target => target?.matches?.('.admin-card-list,.r2-hand-scroll');
  root.addEventListener('scroll', event => { if (latest?.model.ui.selectedCardRef && inScroller(event.target)) queueLayout(); },
    { capture: true, passive: true, signal: lifetime.signal });
  root.addEventListener('load', event => { if (event.target?.tagName === 'IMG') queueLayout(); },
    { capture: true, signal: lifetime.signal });
  // The hand slides up and down: where it comes to rest moves the notice above it.
  listener('transitionend', event => { if (event.target?.matches?.('.r2-hand-host')) queueLayout(); });
  listener('animationend', event => { if (event.animationName === 'live-refused') event.target.classList.remove('live-refused'); });
  root.ownerDocument?.fonts?.addEventListener?.('loadingdone', () => { fontEpoch += 1; queueLayout(); }, { signal: lifetime.signal });
  const cpuChoice = cpu ? { ...cpu, onThinking: signal => { if (current()) thinking.hear(signal); cpu.onThinking?.(signal); } } : null;
  const sides = createSurfaceOpponents({ session, scope, aiSeat, ui, paced: timers.paced, cancelPaced: timers.cancelPaced,
    current, onError, render, cpuChoice });
  if (!sides.ok) { thinking.close(); lifetime.abort(); observer?.disconnect(); handDock?.dispose(); ui.dispose(); return sides; }
  opponents = sides.value;
  const surface = Object.freeze({
    refresh() { const read = ui.read(); render(read); opponents.startCpu(latest); opponents.startTutorial(); return read; },
    configure(options) { if (options.renderQuality) scenes.setRenderQuality(options.renderQuality); if (typeof options.lowGpu === 'boolean') { lowGpu = options.lowGpu; scenes.setLowGpu(lowGpu); } if (options.view) view = options.view; if (typeof options.effectsEnabled === 'boolean') effectsEnabled = options.effectsEnabled; if (typeof options.tapDetails === 'boolean') tapDetails = options.tapDetails; if (options.online !== undefined) online = options.online; if (options.avatars !== undefined) avatars = options.avatars; return this.refresh(); },
    escape() { if (!disposed) escape(); },
    startAi() { return opponents.startAi(); },
    // The CPU's timing for the match log (surface-opponents.js), null with no CPU seat.
    cpuStats() { return opponents.cpuStats(); },
    switchViewer(seatId) { pointer.stopPress(); fx.clear(); const read = ui.switchViewer(seatId); render(read); return read; },
    dispose() {
      if (!disposed) {
        thinking.close(); root.removeAttribute('data-cpu-thinking');
        disposed = true; handDrag.dispose(); selectionPeek.hide(); lifetime.abort(); observer?.disconnect(); scenes.dispose();
        fx.dispose();
        handDock?.dispose();handDock=null;
        timers.clear(); surfaceLayout.dispose(); opponents.dispose(); opening.dispose(); ui.dispose(); syncResultFx(root,false); latest = null; pointer.dispose();
        regionKeys.clear(); log.reset();
      }
      return { ok: true, value: null };
    }
  });
  session.track(surface);
  surface.refresh();
  opponents.startCpu(latest);
  return { ok: true, value: surface };
}
