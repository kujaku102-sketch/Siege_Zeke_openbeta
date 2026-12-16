import './styles.css';
import './ui/ability-help.css';
import './ui-refresh/wireframe/board.css';
import './ui-refresh/hud-skin.css';
import './ui-refresh/hud-sprites.css';
import { createMatchLifecycleController } from './adapters/match-lifecycle-controller.js';
import { CARD_VERSION, RULE_VERSION } from './game/runtime/versions.js';
import { mountRuntimeMatch } from './ui-refresh/runtime-match-surface.js';
import { loadWebglScenes } from './ui-refresh/surface-scenes.js';
import { runtimeShellHtml } from './ui-refresh/runtime-shell-view.js';
import { patchHtml } from './ui-refresh/dom-patch.js';
import { isIosWebKit, readSavedView, resolveView, saveView } from './ui-refresh/model.js';
import { RENDER_SCALE_STORAGE_KEY, RENDER_STORAGE_KEY, readRenderPreference, readRenderScale, resolveRenderMode, urlRenderPreference, urlRenderScale } from './ui-refresh/render-mode.js';
import { renderQualityFor } from './ui-refresh/wireframe/render-resolution.js';
import { backScreen, escapeScreen, isFlowScreen, nextScreen, onlineDoor } from './ui-refresh/screen-flow.js';
import { markTutorialDone, readTutorialDone } from './ui-refresh/tutorial-items.js';
import { isFullscreen, toggleFullscreen } from './ui-refresh/fullscreen.js';
import { syncEntryLogoGlitch } from './ui-refresh/entry-logo-glitch.js';
import { syncEntryCrtViewport } from './ui-refresh/entry-crt-viewport.js';
import { syncFlowCrtViewport } from './ui-refresh/flow-crt-viewport.js';
import { syncLiveInputLocks } from './ui-refresh/input-lock.js';
import { noticeText } from './ui-refresh/notice-text.js';
import { installMobileViewport } from './ui-refresh/mobile-viewport.js';
import { captureDeckViewport, restoreDeckViewport } from './ui/deck-viewport.js';
import { attachRowScroll } from './ui/row-scroll.js';
import { deckFileJson, deckFileName, readDeckFile } from './ui/deck-file.js';
import { preloadCpu } from './cpu/index.js';
import { cpuChoices, cpuSwitchText, readCpuChoice, saveCpuChoice } from './ui/cpu-choice.js';
import { installAbilityHelp } from './ui/ability-help.js';
import { registerLocalFonts } from './ui/local-fonts.js';
import { memoryEstimate, sampleMemory } from './ui-refresh/memory-estimate.js';
import { clearSavedFiles, loadBuildRevision } from './ui-refresh/debug-tools.js';
import { createErrorLog, errorLogText } from './ui-refresh/error-log.js';
import { FX_SPEED_STORAGE_KEY, readFxSpeed, setFxSpeed } from './ui-refresh/fx-speed.js';

// The debug window's error log listens from here on. A new entry redraws an open window once a quarter second later,
// never from a redraw it caused itself (a failing redraw would feed itself).
let errorRedraw = null, errorRedrawing = false;
const errorLog = createErrorLog(window,{changed:() => {
  if (!host.debug || errorRedraw || errorRedrawing) return;
  errorRedraw = setTimeout(() => {errorRedraw = null;errorRedrawing = true;try {renderShell();} finally {setTimeout(() => {errorRedrawing = false;},0);}},250);
}});
import { MAX_SAVED_DECKS, deckToRecipe, loadSavedDecks, normalizeSavedDeck, recommendDeck, saveDeckCollection, validateDeck } from './game/deck-builder.js';
import { registerPwa } from './pwa.js';
import { MATCH_LOGS, REPLAYS, loadStored, storedExport } from './adapters/match-record-store.js';
import { archiveRetiredMatch } from './adapters/match-archive.js';
import { sendMatchLog } from './adapters/match-log-sender.js';
import { buildMatchLog } from './adapters/match-log.js';
import { TUTORIAL_WIN_CHECKPOINT, loadTutorialWinBoard } from './tutorial-boards/index.js';
import { createOnlineClient } from './network/online-client.js';
import { onlineNameProblem, preferDiscordName, readOnlineProfile, saveOnlineProfile } from './ui-refresh/online-profile.js';
import { createDiscordLogin } from './network/discord-login.js';
import { discordLoginShown } from './config/discord-login.js';
import { finishDiscordLogin, startDiscordLogin } from './ui-refresh/online-login.js';
import { onlineEndpoint } from './network/endpoint.js';
import { normalizeRoomCode } from './network/room-code.js';
import { typedRoomCode } from './ui-refresh/online-screens-view.js';

// Host preferences never hold an engine state. One lifecycle owns the single
// Authority; all game actions go through the current bound seat ports.
const root = document.querySelector('#app');
const EFFECTS_STORAGE_KEY = 'sz-ui-effects';
const SEND_LOGS_STORAGE_KEY = 'sz-send-match-logs';
// As a match is replaced, left or the page closes, its replay and log are kept in this
// browser, and a finished match's log is sent when the player switched sending on.
// The Discord login (design サーバー設計-Discordログイン.md), only where it is offered (config/discord-login.js). A storage the
// browser refuses to open reads as none.
const storageNamed = name => {try {return globalThis[name] ?? null;} catch {return null;}};
const discordLogin = discordLoginShown({hostname:location.hostname,search:location.search})
  ? createDiscordLogin({endpoint:onlineEndpoint({hostname:location.hostname,search:location.search}),storage:storageNamed('localStorage'),session:storageNamed('sessionStorage')}) : null;
const discordProfile = () => discordLogin?.profile() ?? null;
const SHOW_AVATAR_KEY = 'sz-online-show-avatar';
const storedCounts = () => ({replays:loadStored(localStorage,REPLAYS).length,logs:loadStored(localStorage,MATCH_LOGS).length});
// The retired match's CPU timing goes into its log (match-log.js cpu) while its surface is still the one mounted.
const lifecycle = createMatchLifecycleController({onRetire:retired => {
  if (archiveRetiredMatch(retired,{storage:localStorage,sendEnabled:host.sendMatchLogs,send:sendMatchLog,cpu:surface?.cpuStats?.() ?? null}).kept) host.storedCounts = storedCounts();}});
// The opponent CPU (ui/cpu-choice.js): its list, the one chosen (kept in this browser). ?e2e=1&cpu-stale=1 offers a
// learned CPU of other rules too, for looking at the screen only.
const cpuAllowStale = new URLSearchParams(location.search).get('e2e') === '1' && new URLSearchParams(location.search).get('cpu-stale') === '1';
const host = {screen:'entry',mode:'sandbox',tutorialId:'basics',
  view:resolveView({pathname:location.pathname,saved:readSavedView(localStorage),mobile:navigator.userAgentData?.mobile,userAgent:navigator.userAgent,maxTouchPoints:navigator.maxTouchPoints}).view,
  playerDeckId:'start-red',aiDeckId:'start-yellow',playerUserId:'doors_zx',aiUserId:'doors_zx',savedDecks:loadSavedDecks(),
  deckBuilder:{open:false,query:'',color:'all',recommendColor:'赤',strategy:'balanced',recommendationNote:'',autoBuildOpen:false,draft:normalizeSavedDeck({id:'',name:'新規デッキ',userId:'doors_zx',cards:{}},'')},
  options:false,notice:'',storedCounts:storedCounts(),sendMatchLogs:localStorage.getItem(SEND_LOGS_STORAGE_KEY) === 'on',tapDetails:true,effectsEnabled:localStorage.getItem(EFFECTS_STORAGE_KEY) === "on",
  masterVolume:Math.max(0,Math.min(10,Number.parseInt(localStorage.getItem('sz-master-volume') ?? '7',10) || 0)),
  logoNoiseProfile:localStorage.getItem('sz-logo-noise-profile') || 'random',logoVideoName:'',actor:'player',opponentControl:'manual',
  catalogOpen:false,catalog:{query:'',expansion:'all',catalogOwner:'player'},tutorialDone:readTutorialDone(globalThis.localStorage),
  cpuChoices:cpuChoices({allowStale:cpuAllowStale}),aiCpuId:readCpuChoice(storageNamed('localStorage'),cpuChoices({allowStale:cpuAllowStale})),
  // Online play (design §14): open only where a server is set (endpoint.js); the player's profile (online-profile.js) is
  // kept in this browser, and the name screen's draft and its problem live here until it is kept.
  online:{available:onlineEndpoint({hostname:location.hostname,search:location.search}) !== null,profile:readOnlineProfile(storageNamed('localStorage'),discordProfile()),nameDraft:null,nameProblem:null,
    login:discordLogin ? {busy:false,error:null} : null,
    code:'',state:null,error:null,copied:false,confirming:false},canShare:typeof navigator.share === 'function',
  // 「アイコンを相手に見せる」 (design Q2): on until turned off; off, the room is not shown the login's ticket.
  discordLogin:Boolean(discordLogin),showAvatar:(() => {try {return localStorage.getItem(SHOW_AVATAR_KEY) !== 'off';} catch {return true;}})()};
let surface = null, session = null, screenRendered = null, entryLogoVideoFile = null;
let shellGeneration = 0, adminSerial = 0, press = null, suppressDeckClickUntil = 0;
installAbilityHelp(root);registerLocalFonts();
const mobileViewport = installMobileViewport(root);
// The raw code goes to the console only; the player sees a sentence or nothing.
// In a match (not a tutorial, whose notice stays for its step) it goes after 3 s, or sooner once the player's next move
// goes through (runtime-match-surface.js) (文豪, 2026-11-03, M6).
let noticeTimer = null;
const NOTICE_MS = 3000;
const notice = code => {const text = noticeText(code);console.debug('[notice]',code);if (text === null) return;host.notice = text;renderShell();
  clearTimeout(noticeTimer);if (host.screen === 'game' && host.mode !== 'tutorial') noticeTimer = setTimeout(() => {if (host.notice === text) {host.notice = '';renderShell();}},NOTICE_MS);};
// A sentence of the shell's own (the CPU's switch, ui/cpu-choice.js) shown as a notice is.
const say = text => {host.notice = text;renderShell();
  clearTimeout(noticeTimer);if (host.screen === 'game' && host.mode !== 'tutorial') noticeTimer = setTimeout(() => {if (host.notice === text) {host.notice = '';renderShell();}},NOTICE_MS);};
// Render mode (V092-09): compat draws no WebGL title, logo noise, 3D board, HUD or result shader,
// only SVG/CSS. iOS WebKit starts in compat (context and memory limits) and a lost context drops to
// it; the player picks auto / compat / full, kept in this browser only. ?render= wins and is not saved.
const renderDetection = {iosWebKit:isIosWebKit({userAgent:navigator.userAgent,platform:navigator.platform,maxTouchPoints:navigator.maxTouchPoints})};
const readRenderSaved = () => {try {return readRenderPreference(localStorage.getItem(RENDER_STORAGE_KEY));} catch {return 'auto';}};
host.renderPreference = readRenderSaved();host.renderContextLost = false;
const renderMode = () => resolveRenderMode({url:location.search,saved:host.renderPreference,detection:renderDetection,contextLost:host.renderContextLost});
const lowGpu = () => renderMode().mode === 'compat';
// What a match surface takes from the mode: no WebGL, and canvases drawn at CSS pixels, in compat.
// The full-mode scale: ?renderScale= (not saved) over the debug window's choice (kept in this browser).
const readRenderScaleSaved = () => {try {return readRenderScale(localStorage.getItem(RENDER_SCALE_STORAGE_KEY));} catch {return null;}};
host.renderScale = readRenderScaleSaved();
const renderScale = () => urlRenderScale(location.search) ?? host.renderScale;
const renderOptions = () => {const {mode} = renderMode();return {lowGpu:mode === 'compat',renderQuality:renderQualityFor(mode,renderScale())};};
// The effect speed of the debug window, kept in this browser; ×1 unless one was picked.
host.fxSpeed = setFxSpeed((() => {try {return readFxSpeed(localStorage.getItem(FX_SPEED_STORAGE_KEY));} catch {return 1;}})());
function pickFxSpeed(value) {
  host.fxSpeed = setFxSpeed(value);
  try {localStorage.setItem(FX_SPEED_STORAGE_KEY,String(host.fxSpeed));} catch {/* the choice still holds for this page */}
  renderShell();
}
function setRenderScale(value) {
  host.renderScale = readRenderScale(value);
  try {localStorage.setItem(RENDER_SCALE_STORAGE_KEY,String(host.renderScale ?? 1));} catch {/* the choice still holds for this page */}
  surface?.configure(renderOptions());renderShell();
}
const entryEffects = () => host.screen === 'entry' && host.effectsEnabled && !lowGpu() && !host.deckBuilder.open && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
// The flow screens take the title's curved CRT on the same terms (文豪, 2026-11-05).
const flowEffects = () => isFlowScreen(host.screen) && host.effectsEnabled && !lowGpu() && !host.deckBuilder.open && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let webglPrefetched = false;
function renderShell(replace = false) {
  host.render = renderMode();host.renderUrl = urlRenderPreference(location.search);host.renderScaleUrl = urlRenderScale(location.search);
  // full: the WebGL board and HUD (three.js) are fetched once, at the first render in full, so a match does not wait
  // for them; compat never fetches them. After a failure only a match opened later asks again (surface-scenes).
  if (host.render.mode !== 'compat' && !webglPrefetched) {webglPrefetched = true;loadWebglScenes().catch(() => {});}
  document.body.dataset.view = host.view;
  const viewport = captureDeckViewport(root);
  host.fullscreen = isFullscreen(document);
  const bound = session?.port(host.actor), read = bound?.ok ? bound.value.query() : null;
  host.busy = Boolean(read?.ok && read.value.requiredInput);
  const tutorial = host.mode === 'tutorial' ? session?.tutorial() : null;
  host.tutorialSkip = Boolean(tutorial?.ok && !tutorial.value.flow.complete);
  host.errors = host.debug ? {entries:errorLog.entries(),total:errorLog.total(),copied:host.errorCopied ?? null} : null;
  host.activeSeat = read?.ok ? read.value.status.activeSeat : 'player';
  const html = runtimeShellHtml(host);
  if (replace || screenRendered !== host.screen || !root.querySelector('[data-shell-overlays]')) {root.innerHTML = html;screenRendered = host.screen;}
  else {
    const template = document.createElement('template');template.innerHTML = html;
    patchHtml(root.querySelector('[data-shell-overlays]'),template.content.querySelector('[data-shell-overlays]').innerHTML);
    const flow = root.querySelector('[data-flow-screen]'), nextFlow = template.content.querySelector('[data-flow-screen]');
    if (flow && nextFlow) patchHtml(flow,nextFlow.innerHTML);
    const entry = root.querySelector('.r2-entry img'), next = template.content.querySelector('.r2-entry img');
    if (entry && next) entry.src = next.src;
    root.querySelector('.r2-content')?.setAttribute('data-effects',host.effectsEnabled ? 'on' : 'off');
  }
  restoreDeckViewport(root,viewport);
  // The flow screen's glass goes first: a title coming back slides in over the page it leaves (crt-slide.js).
  syncFlowCrtViewport(root,flowEffects());
  // The title's glass plays the logo noise in its own context; the noise gets a canvas of its own only without the glass.
  const logoNoise = {profile:host.logoNoiseProfile,videoFile:entryLogoVideoFile};
  const entryGlass = syncEntryCrtViewport(root,entryEffects(),{menuOpen:host.options,debugOpen:Boolean(host.options && host.debug),
    debug:{build:host.build,errors:host.errors,memory:host.memory,renderScale:host.renderScale ?? 1,renderScaleUrl:host.renderScaleUrl,compat:host.render?.mode === 'compat',fxSpeed:host.fxSpeed},view:host.view,fullscreen:host.fullscreen,tapDetails:host.tapDetails,effectsEnabled:host.effectsEnabled,masterVolume:host.masterVolume,storedCounts:host.storedCounts,sendMatchLogs:host.sendMatchLogs,discordLogin:host.discordLogin,showAvatar:host.showAvatar,logoNoise,
    onReadyChange:() => syncLiveInputLocks(root,{optionsOpen:host.options || Boolean(host.debug),entryCrtReady:Boolean(root.querySelector('.r2-entry-crt-ready'))})});
  syncEntryLogoGlitch(root,entryEffects() && !entryGlass,logoNoise);
  syncLiveInputLocks(root,{optionsOpen:host.options || Boolean(host.debug),entryCrtReady:Boolean(root.querySelector('.r2-entry-crt-ready'))});
  mobileViewport.sync(host.view,host.screen);
}
// A choice from the title or the options window is kept; it also clears a loss-driven fallback.
function setRenderPreference(value) {
  host.renderPreference = readRenderPreference(value);host.renderContextLost = false;
  try {localStorage.setItem(RENDER_STORAGE_KEY,host.renderPreference);} catch {/* the choice still holds for this page */}
  surface?.configure(renderOptions());renderShell();
}
// A WebGL context was lost: drop to compat for this page and say so; the player can switch back.
function degradeAfterLoss() {
  if (lowGpu()) return;
  host.renderContextLost = true;surface?.configure(renderOptions());
  host.notice = '描画が不安定になったため軽量表示（WebGLなし）に切り替えました。タイトルのオプションで戻せます。';renderShell();
}
// Every way into a match the player takes says 準備中… first (文豪, 2026-11-04, 4-1): the build blocks the page and the
// first paint of the board holds the GPU, so the shell is drawn with it, and the build runs as a task after the frame
// that paints it (inside a frame callback, two frames on, its WebGL work waited on that frame's raster and the board
// came later). A press meanwhile does nothing. The e2e hook still starts at once.
let preparing = false;
function prepared(enter) {
  if (preparing) return;
  preparing = true;host.preparing = true;renderShell();
  requestAnimationFrame(() => setTimeout(async () => {
    try {await enter();} finally {preparing = false;if (host.preparing) {host.preparing = false;renderShell();}}
  },0));
}
// The debug page (文豪, 2026-11-04) is the options window's second page, on the title (HTML and CRT menus) and the
// board: デバッグ ▶ slides to it, ◀ 戻る and Escape slide back. Its memory estimate is counted only while it shows:
// when it opens and on its 更新. A count still running when the page or the window closes, or counts again, is dropped.
let memorySerial = 0;
const debugShown = () => host.options && host.debug && Boolean(root.querySelector('[data-debug-page] [data-memory-estimate]'));
async function measureMemory() {
  const serial = ++memorySerial;host.memory = null;renderShell();
  if (!debugShown()) return;
  const facts = await sampleMemory(document,window);
  if (serial !== memorySerial || !debugShown()) return;
  host.memory = memoryEstimate(facts);renderShell();
}
// The window scrolls back to its top and the focus moves to the page shown.
function turnOptionsPage(focus) {
  root.querySelector('.r2-pager')?.closest('section')?.scrollTo?.(0,0);
  root.querySelector(focus)?.focus({preventScroll:true});
}
function openDebug() {host.options = true;host.debug = true;host.errorCopied = null;const counted = measureMemory();turnOptionsPage('[data-debug-page] [data-debug-close]');return counted;}
function closeDebug() {host.debug = false;memorySerial += 1;renderShell();turnOptionsPage('[data-options-page] [data-debug-open]');}
// まとめてコピー: the clipboard API, or a hidden text area where it is refused (an insecure origin).
async function copyErrors() {
  const value = errorLogText(errorLog.entries());
  let copied = false;
  try {await navigator.clipboard.writeText(value);copied = true;} catch {
    const area = document.createElement('textarea');area.value = value;area.setAttribute('readonly','');area.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.append(area);area.select();try {copied = document.execCommand('copy');} catch {copied = false;}area.remove();
  }
  host.errorCopied = copied;renderShell();
}
// 保存したファイルを消して読み直す: asked once, then every service worker and cache of this site go before the reload.
async function clearAndReload() {
  if (!window.confirm('service worker の登録を外し、キャッシュを消してから読み直します。設定や対戦ログは消しません。よろしいですか？')) return;
  try {await clearSavedFiles();} finally {location.reload();}
}
function attachSession(next,extra = {}) {
  host.preparing = false;
  surface?.dispose();surface = null;session = next;shellGeneration += 1;
  host.screen = 'game';host.options = false;host.debug = false;host.notice = '';host.actor = session.scope().seatIds[0];renderShell(true);
  const mounted = mountRuntimeMatch({root:root.querySelector('[data-match-root]'),session,viewerSeat:host.actor,view:host.view,...renderOptions(),onContextLost:degradeAfterLoss,
    boardStyle:new URLSearchParams(location.search).get('board') === 'classic' ? 'classic' : 'wireframe',
    aiSeat:host.mode === 'ai' || host.mode === 'sandbox' && host.opponentControl === 'ai' ? session.scope().seatIds[1] : null,
    // A CPU match's opponent is the CPU chosen by name; it says so when it gives way to a lighter one.
    cpu:host.mode === 'ai' ? {cpuId:host.aiCpuId,storage:storageNamed('localStorage'),allowStale:cpuAllowStale,onSwitch:record => say(cpuSwitchText(record))} : null,
    effectsEnabled:host.effectsEnabled,tapDetails:host.tapDetails,onError:notice,onMenu:() => {host.options = true;host.debug = false;renderShell();},onTitle:leaveMatch,
    onRematch:() => prepared(() => {const result = lifecycle.rematch();if (result.ok) attachSession(result.value);else notice(result.error.code);}),
    onTutorialSkip:() => prepared(skipTutorial),onSaveLog:saveMatchLog,onToMenu:() => leaveMatch(nextScreen('game',host.mode === 'tutorial' ? 'tutorial-complete' : 'match-menu')),onNoticeClear:() => {if (host.notice) {host.notice = '';renderShell();}},...extra});
  if (mounted.ok) surface = mounted.value;else notice(mounted.error.code);
}
function startMatch(mode = host.mode,tutorialId = host.tutorialId,seed = crypto.getRandomValues(new Uint32Array(1))[0]) {
  markWonTutorial();
  const saved = id => host.savedDecks.find(deck => `custom:${deck.id}` === id), player = saved(host.playerDeckId), ai = saved(host.aiDeckId);
  // A CPU match opens by the rulebook's 2.4 (each user keeps or redraws once before the first turn, dice for the first player;
  // 文豪, 2026-11-05: 「CPU戦でもマリガン経路は入れる」). ?opening=legacy keeps the old start (the player first) for comparing.
  // Tutorials and the sandbox keep the old start.
  const opening = mode === 'ai' && new URLSearchParams(location.search).get('opening') !== 'legacy' ? {openingProtocol:'v2.4'} : {};
  if (mode !== 'tutorial') {const invalid = [player,ai].find(deck => deck && !validateDeck(deck).valid);
    if (invalid) {host.deckBuilder.open = true;host.deckBuilder.draft = structuredClone(invalid);host.notice = `「${invalid.name}」は構築規定の修正が必要です。`;renderShell();return {ok:false,error:{code:'INVALID_DECK'}};}}
  const result = lifecycle.start({matchId:crypto.randomUUID(),seatIds:['player','ai'],seed,ruleVersion:RULE_VERSION,cardVersion:CARD_VERSION,gameOptions:{
    ...opening,mode,tutorialId,playerDeckId:mode === 'tutorial' ? 'red' : player ? 'red' : host.playerDeckId,aiDeckId:mode === 'tutorial' ? 'yellow' : ai ? 'yellow' : host.aiDeckId,
    playerDeckRecipe:mode === 'tutorial' ? null : player ? deckToRecipe(player) : null,aiDeckRecipe:mode === 'tutorial' ? null : ai ? deckToRecipe(ai) : null,
    playerUserId:mode === 'tutorial' ? 'doors_zx' : player?.userId ?? host.playerUserId,aiUserId:mode === 'tutorial' ? 'doors_zx' : ai?.userId ?? host.aiUserId,sandboxDeckSetup:mode === 'sandbox'}});
  if (result.ok) {host.mode = mode;host.tutorialId = tutorialId;attachSession(result.value);} else notice(result.error.code);
  return result;
}
// A finished match or tutorial ends on the end screen, whose buttons leave for the match menu (the tutorial list) or the
// title (文豪, 2026-11-01). A skipped tutorial starts its own win board as a new match, the opponent at STR 0 and the closing
// line (文豪, 2026-10-29 and 2026-10-31), so it counts as cleared like a played one. The match left is retired like any replaced one.
async function skipTutorial() {
  const generation = shellGeneration, board = await loadTutorialWinBoard(host.tutorialId);
  // Left, or skipped already, while the board was read: nothing to skip any more.
  if (generation !== shellGeneration) return;
  const result = board.ok ? lifecycle.startFromCheckpoint({file:board.value,checkpointId:TUTORIAL_WIN_CHECKPOINT}) : board;
  if (result.ok) attachSession(result.value);else notice(result.error.code);}
// The match options' [チュートリアルをスキップ] asks once, then closes the options and skips (文豪, 2026-11-04).
function confirmTutorialSkip() {
  if (!window.confirm('チュートリアルをスキップします。このチュートリアルはクリア済みになり、最後の台詞の場面から始まります。よろしいですか？')) return;
  host.options = false;host.debug = false;
  prepared(skipTutorial);
}
// The end screen's [対戦ログを保存]: this match's log as it stands, in the stored logs' own export form.
function saveMatchLog() {
  // The record with the CPU's timing (match-log.js cpu) when the match has a CPU.
  const record = session?.matchRecord?.(), cpu = surface?.cpuStats?.() ?? null, replay = record?.ok && cpu ? {ok:true,value:{...record.value,cpu}} : record;
  const feed = replay?.ok ? session.port(session.scope().seatIds[0]).value?.events({afterEventId:null}) : null;
  if (!feed?.ok) return notice(feed?.error?.code ?? replay?.error?.code ?? 'MATCH_RECORD_UNAVAILABLE');
  downloadStored('match-log',MATCH_LOGS,[buildMatchLog(replay.value,feed.value.events,new Date())]);}
function downloadStored(name,place,items) {const link = document.createElement('a');link.href = URL.createObjectURL(new Blob([storedExport(place,items)],{type:'application/json'}));link.download = `siege-zeke-${name}-${new Date().toISOString().slice(0,10)}.json`;link.click();URL.revokeObjectURL(link.href);}
// Leaving a won tutorial by any way marks it finished in this browser (Q5): the title, the end screen, another match or
// tutorial started over it (startMatch, before host.mode / host.tutorialId change), and the page closed or reloaded.
// leaveMatch keeps its own copy of markWonTutorial's line (tests/screen-flow.test.js pins its text).
const tutorialWon = () => host.mode === 'tutorial' && session?.tutorial?.().value?.flow?.complete === true;
// A browser may refuse even the reading of localStorage; this runs first in pagehide and startMatch, so it must not throw.
const markWonTutorial = () => {try {if (tutorialWon()) host.tutorialDone = markTutorialDone(globalThis.localStorage,host.tutorialId);} catch {/* the tutorial stays unmarked */}};
function leaveMatch(screen = nextScreen('game','leave')) {if (tutorialWon()) host.tutorialDone = markTutorialDone(globalThis.localStorage,host.tutorialId);lifecycle.leave();if (host.mode === 'online') {leaveOnline();host.mode = 'ai';}surface = null;session = null;shellGeneration += 1;host.debug = false;host.screen = screen;host.options = false;host.catalogOpen = false;host.notice = '';renderShell(true);
  if (screen !== 'entry') root.querySelector('[data-flow-back]')?.focus({preventScroll:true});}
// Entry flow screens move by their own buttons and Escape only, never by the browser history (Q14).
// Focus follows the move (a re-render drops it to the body, out of reach of Escape): a flow screen
// starts on its [戻る], the title on the button that opened the screen just left.
function goTo(screen) {if (!screen) return;const from = host.screen;if (from === 'online-room' && screen !== 'game') leaveOnline();host.online.error = null;host.online.nameProblem = null;host.screen = screen;host.options = false;host.debug = false;host.catalogOpen = false;host.notice = '';renderShell();
  const opener = {'tutorial-select':'[data-flow="open-tutorials"]','battle-setup':'[data-flow="open-battle"]'}[from];
  root.querySelector(screen === 'entry' ? opener ?? '[data-mode]' : '[data-flow-back]')?.focus({preventScroll:true});}
// Online play (P02B) without a server: its button is marked 準備中 and does nothing.
function onOnlineBattle() {}
// Online play with a server (design §14.1): one client for the page, made at the first way in. What the room says redraws
// the screen; once its match runs, the remote session is mounted like a local one, and a finished match shows the room's end.
let online = null, onlineTicker = null, onlineUnwatch = null, copiedTimer = null, awaitedRemote = null;
function onlineClient() {
  if (online) return online;
  const endpoint = onlineEndpoint({hostname:location.hostname,search:location.search});
  if (!endpoint) return null;
  online = createOnlineClient({endpoint,storage:localStorage});
  online.subscribe(onlineChanged);
  return online;
}
function onlineChanged(state) {
  host.online.state = state;
  const remote = online?.session();
  // The match is mounted once its first state can be read (the client names the match a moment before); until then it waits
  // for the session's first change.
  if (state.status === 'playing' && remote && session !== remote) {
    if (remote.readStamp(remote.viewerSeat()).value?.available) return attachOnline(remote);
    if (awaitedRemote !== remote) {awaitedRemote = remote;const off = remote.onChange(() => {off();if (online && session !== remote) onlineChanged(online.state());});}
  }
  // A login the room did not take: forgotten here, and the player is told how to log in again (design §14.2).
  if (['invalid','expired'].includes(state.ticketStatus) && discordProfile()) {discordLogin.logout();refreshOnlineProfile();host.online.login.error = 'LOGIN_EXPIRED';}
  if (session && session === remote) surface?.configure({online:state.outcome ?? {},...avatarsChange(state)});
  syncOnlineTicker();renderShell();
}
// The two circles' pictures, given to the match only when they change.
let shownAvatars = null;
const avatarsOf = state => ({self:state?.you?.avatar ?? null,opponent:state?.opponent?.avatar ?? null});
function avatarsChange(state) {const next = avatarsOf(state), key = JSON.stringify(next);if (key === shownAvatars) return {};shownAvatars = key;return {avatars:next};}
const refreshOnlineProfile = () => {host.online.profile = readOnlineProfile(storageNamed('localStorage'),discordProfile());};
function attachOnline(remote) {
  lifecycle.leave();host.mode = 'online';host.online.confirming = false;
  shownAvatars = JSON.stringify(avatarsOf(host.online.state));
  attachSession(remote,{online:host.online.state.outcome ?? {},avatars:avatarsOf(host.online.state)});
  onlineUnwatch?.();onlineUnwatch = remote.onChange(() => surface?.refresh());
  syncOnlineTicker();
}
// The room's clock, the opponent's grace and the player's own reconnecting count down once a second while they show.
function syncOnlineTicker() {
  const state = host.online.state, counting = state && (host.screen === 'online-room' && state.expiresAt || host.screen === 'game' && (state.opponentAwayUntil || state.selfAwayUntil));
  if (counting && !onlineTicker) onlineTicker = setInterval(() => {host.now = Date.now();renderShell();},1000);
  else if (!counting && onlineTicker) {clearInterval(onlineTicker);onlineTicker = null;}
}
// A finished online match is kept in this browser like a local one (its replay and log, from the room's record); its log
// is not sent from here, the room writes it (design §10).
let archivedOnline = null;
function archiveOnline() {
  const remote = online?.session();
  if (!remote || remote === archivedOnline) return;
  archivedOnline = remote;
  try {if (archiveRetiredMatch(remote,{storage:localStorage}).kept) host.storedCounts = storedCounts();} catch {/* keeping a record never blocks leaving */}
}
function leaveOnline() {
  archiveOnline();onlineUnwatch?.();onlineUnwatch = null;online?.leave();
  Object.assign(host.online,{state:null,error:null,copied:false,confirming:false});syncOnlineTicker();
}
// The deck chosen at the door, as the room reads it: a start deck by id, or a saved deck's recipe with its user.
function onlineDeck() {
  const saved = host.savedDecks.find(deck => `custom:${deck.id}` === host.playerDeckId);
  return saved ? {userId:saved.userId,deck:{kind:'custom',recipe:deckToRecipe(saved)}} : {userId:host.playerUserId,deck:{kind:'start',deckId:host.playerDeckId}};
}
async function enterRoom(join) {
  const client = onlineClient();if (!client) return;
  host.online.error = null;
  const code = join ? normalizeRoomCode(host.online.code) : null;
  if (join && !code) {host.online.error = {code:'ROOM_CODE_INVALID'};return renderShell();}
  const name = host.online.profile?.name || undefined;
  // The login's ticket goes with the name only while 「アイコンを相手に見せる」 is on.
  const ticket = host.showAvatar ? discordLogin?.ticket() ?? undefined : undefined;
  if (host.online.login?.error === 'LOGIN_EXPIRED') host.online.login.error = null;
  const result = join ? await client.joinRoom(code,{name,ticket}) : await client.createRoom({name,ticket});
  if (result.ok) goTo(nextScreen(host.screen,'room'));else renderShell();
}
async function copyRoomCode() {
  const display = host.online.state?.display ?? '';
  try {await navigator.clipboard.writeText(display);} catch {return notice('COPY_FAILED');}
  host.online.copied = true;renderShell();clearTimeout(copiedTimer);copiedTimer = setTimeout(() => {host.online.copied = false;renderShell();},2000);
}
// The name screen's 決定: a name of 1–16 characters is kept (in this browser where it may) and the door opens.
function keepOnlineName() {
  const draft = host.online.nameDraft ?? host.online.profile?.name ?? '', problem = onlineNameProblem(draft);
  if (problem) {host.online.nameProblem = problem;return renderShell();}
  Object.assign(host.online,{profile:saveOnlineProfile(storageNamed('localStorage'),draft,discordProfile()),nameDraft:null,nameProblem:null});
  goTo(nextScreen('online-name','done'));
}
// [Discordでログイン]: the page goes to Discord; it stays only when the way out failed, saying why.
async function loginWithDiscord() {
  const login = host.online.login;if (!discordLogin || !login || login.busy) return;
  Object.assign(login,{busy:true,error:null});renderShell();
  const result = await startDiscordLogin(discordLogin,{session:storageNamed('sessionStorage')});
  if (!result.ok) {Object.assign(login,{busy:false,error:result.error?.code ?? 'DISCORD_ERROR'});renderShell();}
}
// Back from Discord: in, the Discord name becomes the first choice (Q2) and the door opens; out, the name screen says why
// and the player can still type a name.
// The screen opens once the boot splash has played (the page is hidden until then), so the title slides to it as usual.
const bootDone = () => new Promise(resolve => {
  if (document.body.classList.contains('boot-done') || !document.querySelector('#boot-splash')) return resolve();
  const watch = new MutationObserver(() => {if (document.body.classList.contains('boot-done')) {watch.disconnect();resolve();}});
  watch.observe(document.body,{attributes:true,attributeFilter:['class']});
});
async function finishLoginOnReturn() {
  if (!discordLogin) return;
  const result = await finishDiscordLogin(discordLogin);
  if (!result) return;
  await bootDone();
  if (result.ok) {preferDiscordName(storageNamed('localStorage'));refreshOnlineProfile();host.online.login.error = null;host.online.nameDraft = null;return goTo('online-entry');}
  host.online.login.error = result.error?.code ?? 'DISCORD_ERROR';
  goTo('online-name');
}
function shareRoomCode() {void navigator.share?.({text:`Siege÷Zeke の部屋コード：${host.online.state?.display ?? ''}`}).catch(() => {});}
function newDeckDraft() {host.deckBuilder.draft = normalizeSavedDeck({name:'新規デッキ',userId:'doors_zx',cards:{}},'');}
function admin(action) {
  if (!session) return {ok:false,error:{code:'MATCH_UNAVAILABLE'}};
  const control = session.sandboxControl(host.actor), read = session.port(host.actor).value?.query();
  if (!control.ok || !read?.ok) return control.ok ? read : control;
  const result = control.value.submit({commandId:`host:${++adminSerial}`,expectedRevision:read.value.status.revision,action});
  if (result.ok) surface?.refresh();else notice(result.error.code);return result;
}
function switchManualViewer(seatId) {
  if (host.mode !== 'sandbox' || host.opponentControl !== 'manual' || !surface) return {ok:false,error:{code:'UNAVAILABLE_MODE'}};
  const result = surface.switchViewer(seatId);
  if (result.ok) {host.actor = seatId;renderShell();}
  else notice(result.error.code);
  return result;
}
root.addEventListener('click',event => {
  if (event.target.closest('[data-match-root]') || event.target.closest('[data-ability-help]')) return;
  const button = event.target.closest('button');if (!button) return;
  const d = button.dataset, deck = host.deckBuilder;
  // The title's tutorial and battle buttons keep data-mode for the CRT and old links but open their screens.
  if (d.flow === 'open-online') return goTo(onlineDoor(Boolean(host.online.profile)));
  if (d.flow === 'change-name') host.online.nameDraft = null;
  if (d.flow) return goTo(nextScreen(host.screen,d.flow));
  if (button.hasAttribute('data-flow-back')) return goTo(backScreen(host.screen,{named:Boolean(host.online.profile)}));
  if (button.hasAttribute('data-online-name-save')) return keepOnlineName();
  if (button.hasAttribute('data-online-login')) return void loginWithDiscord();
  if (button.hasAttribute('data-online-logout')) {discordLogin?.logout();refreshOnlineProfile();Object.assign(host.online,{nameDraft:null,nameProblem:null});host.online.login.error = null;return renderShell();}
  if (d.onlineNamePick) {const profile = host.online.profile;host.online.nameDraft = d.onlineNamePick === 'discord' ? profile?.discordName ?? '' : profile?.typedName ?? '';host.online.nameProblem = null;return renderShell();}
  // A learned CPU's code is split off the main bundle: it is loaded before the match is mounted (a failed load leaves the
  // simple CPU playing, and the match says so).
  if (d.start === 'ai') return prepared(async () => {await preloadCpu(host.aiCpuId,{allowStale:cpuAllowStale});return startMatch('ai',host.tutorialId);});
  if (d.start) return prepared(() => startMatch(d.start,d.start === 'tutorial' ? d.tutorialId : host.tutorialId));
  if (button.hasAttribute('data-online-battle')) return onOnlineBattle();
  if (button.matches('[data-online-create],[data-online-join],[data-flow="open-join"]') && button.getAttribute('aria-disabled') === 'true') return;
  if (button.hasAttribute('data-online-create')) return void enterRoom(false);
  if (button.hasAttribute('data-online-join')) return void enterRoom(true);
  if (button.hasAttribute('data-online-ready')) return void online?.setReady(onlineDeck());
  if (button.hasAttribute('data-online-unready')) return void online?.setUnready();
  if (button.hasAttribute('data-online-copy')) return void copyRoomCode();
  if (button.hasAttribute('data-online-share')) return shareRoomCode();
  if (button.hasAttribute('data-online-concede')) {host.online.confirming = true;return renderShell();}
  if (button.hasAttribute('data-online-concede-no')) {host.online.confirming = false;return renderShell();}
  if (button.hasAttribute('data-online-concede-yes')) {host.online.confirming = false;online?.concede();return renderShell();}
  if (button.hasAttribute('data-online-leave')) return leaveMatch();
  if (d.mode) return prepared(() => startMatch(d.mode));
  if (d.view) {host.view = d.view;saveView(localStorage,d.view);surface?.configure({view:d.view});return renderShell();}
  if (button.hasAttribute('data-debug-open')) return openDebug();
  if (button.hasAttribute('data-debug-close')) return closeDebug();
  if (button.hasAttribute('data-memory-refresh')) return measureMemory();
  if (button.hasAttribute('data-debug-clear-reload')) return clearAndReload();
  if (button.hasAttribute('data-error-copy')) return copyErrors();
  if (d.renderScale) return setRenderScale(d.renderScale);
  if (d.fxSpeed) return pickFxSpeed(d.fxSpeed);
  if (d.live === 'options') {host.options = true;host.debug = false;}
  else if (d.live === 'close-options') {host.options = false;host.debug = false;}
  else if (d.live === 'home') return leaveMatch();
  else if (button.hasAttribute('data-runtime-tutorial-skip')) return confirmTutorialSkip();
  else if (d.live === 'fullscreen') {void toggleFullscreen(document).then(() => renderShell());return;}
  else if (d.live === 'close-catalog') host.catalogOpen = false;
  else if (button.hasAttribute('data-deck-open')) {deck.open = true;host.options = false;}
  else if (button.hasAttribute('data-deck-close')) {deck.open = false;deck.detailId = null;}
  else if (button.hasAttribute('data-deck-auto-build')) {deck.autoBuildOpen = !deck.autoBuildOpen;deck.managementOpen = false;}
  else if (button.hasAttribute('data-deck-management')) {deck.managementOpen = !deck.managementOpen;deck.autoBuildOpen = false;}
  else if (d.deckCategory) deck.category = d.deckCategory;
  else if (d.deckDetail) deck.detailId = d.deckDetail;
  else if (button.hasAttribute('data-deck-detail-close')) deck.detailId = null;
  else if (button.hasAttribute('data-deck-new')) newDeckDraft();
  else if (button.hasAttribute('data-deck-recommend')) {const result = recommendDeck({userId:deck.draft.userId,color:deck.recommendColor,strategy:deck.strategy,cards:deck.draft.cards});deck.draft.cards = result.cards;deck.recommendationNote = result.explanation;}
  else if (d.deckPlus || d.deckMinus) {if (performance.now() < suppressDeckClickUntil) return;const id = d.deckPlus ?? d.deckMinus;deck.draft.cards[id] = Math.max(0,Number(deck.draft.cards[id] ?? 0)+(d.deckPlus ? 1 : -1));}
  else if (button.hasAttribute('data-deck-save')) {const draft = normalizeSavedDeck(deck.draft,deck.draft.id || `deck-${Date.now()}`);
    if (!validateDeck(draft).valid) return;const index = host.savedDecks.findIndex(item => item.id === draft.id);if (index < 0 && host.savedDecks.length >= MAX_SAVED_DECKS) return;
    if (index < 0) host.savedDecks.push(draft);else host.savedDecks[index] = draft;host.savedDecks = saveDeckCollection(host.savedDecks);deck.draft = structuredClone(draft);}
  else if (button.hasAttribute('data-deck-delete')) {host.savedDecks = saveDeckCollection(host.savedDecks.filter(item => item.id !== deck.draft.id));newDeckDraft();}
  // The deck being built, one deck, its file named after it (deck-file.js).
  else if (button.hasAttribute('data-deck-export')) {const link = document.createElement('a');link.href = URL.createObjectURL(new Blob([deckFileJson(deck.draft)],{type:'application/json'}));link.download = deckFileName(deck.draft.name);link.click();URL.revokeObjectURL(link.href);return;}
  else if (d.storedExport) {const place = d.storedExport === 'logs' ? MATCH_LOGS : REPLAYS;downloadStored(d.storedExport,place,loadStored(localStorage,place));return;}
  else if (button.hasAttribute('data-toggle-send-logs')) {host.sendMatchLogs = !host.sendMatchLogs;localStorage.setItem(SEND_LOGS_STORAGE_KEY,host.sendMatchLogs ? 'on' : 'off');}
  else if (button.hasAttribute('data-title-tap-details')) {host.tapDetails = !host.tapDetails;surface?.configure({tapDetails:host.tapDetails});}
  else if (button.hasAttribute('data-toggle-show-avatar')) {host.showAvatar = !host.showAvatar;try {localStorage.setItem(SHOW_AVATAR_KEY,host.showAvatar ? 'on' : 'off');} catch {/* this page only */}}
  else if (button.hasAttribute('data-toggle-effects')) {host.effectsEnabled = !host.effectsEnabled;localStorage.setItem('sz-ui-effects',host.effectsEnabled ? 'on' : 'off');surface?.configure({effectsEnabled:host.effectsEnabled});}
  else if (d.renderMode) return setRenderPreference(d.renderMode);
  else if (d.volume) {host.masterVolume = Number(d.volume);localStorage.setItem('sz-master-volume',String(host.masterVolume));}
  else if (button.hasAttribute('data-logo-video-clear')) {entryLogoVideoFile = null;host.logoVideoName = '';}
  else if (button.hasAttribute('data-catalog-open')) {host.catalogOpen = true;host.options = false;}
  else if (d.catalogCard) return admin({type:'sandboxAddCard',definitionId:d.catalogCard,targetSeat:host.catalog.catalogOwner});
  else return;
  renderShell();
});
root.addEventListener('input',event => {
  if (event.target.closest('[data-match-root]')) return;
  const deck = host.deckBuilder;
  if (event.target.hasAttribute('data-deck-name')) {deck.draft.name = event.target.value;return;}
  // Typing again takes back the line saying why the last name could not be kept (in place: a redraw would lose the caret).
  if (event.target.hasAttribute('data-online-name')) {host.online.nameDraft = event.target.value;
    if (host.online.nameProblem) {host.online.nameProblem = null;event.target.removeAttribute('aria-invalid');root.querySelector('[data-flow-screen="online-name"] .r2-flow-error')?.remove();}return;}
  // The code reads as the room's letters as it is typed or pasted, its hyphen after the fourth.
  if (event.target.hasAttribute('data-online-code')) {const typed = typedRoomCode(event.target.value);if (event.target.value !== typed) event.target.value = typed;host.online.code = typed;return;}
  if (event.target.hasAttribute('data-deck-query')) deck.query = event.target.value;
  else if (event.target.hasAttribute('data-catalog-query')) host.catalog.query = event.target.value;else return;renderShell();
});
root.addEventListener('change',async event => {
  if (event.target.closest('[data-match-root]')) return;
  const target = event.target, deck = host.deckBuilder;
  if (target.hasAttribute('data-ai-cpu')) {host.aiCpuId = target.value;saveCpuChoice(storageNamed('localStorage'),target.value);return;}
  for (const [key,field] of Object.entries({'deck-load':'load','deck-user':'userId','deck-color':'color','deck-recommend-color':'recommendColor','deck-strategy':'strategy'})) if (target.hasAttribute(`data-${key}`)) {
    if (field === 'load') deck.draft = structuredClone(host.savedDecks.find(item => item.id === target.value) ?? normalizeSavedDeck({},''));else if (field === 'userId') deck.draft.userId = target.value;else deck[field] = target.value;renderShell();return;}
  // One deck or a list of them (deck-file.js); one deck read is opened in the builder.
  if (target.hasAttribute('data-deck-import')) {const generation = shellGeneration;try {const read = readDeckFile(JSON.parse(await target.files?.[0]?.text()),host.savedDecks);if (generation !== shellGeneration || !read) return;host.savedDecks = saveDeckCollection(read.decks);if (read.open) deck.draft = structuredClone(host.savedDecks.find(item => item.id === read.open.id) ?? read.open);else newDeckDraft();} catch {return;}}
  else if (target.hasAttribute('data-logo-profile')) {host.logoNoiseProfile = target.value;localStorage.setItem('sz-logo-noise-profile',target.value);}
  else if (target.hasAttribute('data-logo-video')) {entryLogoVideoFile = target.files?.[0] ?? null;host.logoVideoName = entryLogoVideoFile?.name ?? '';}
  else if (target.hasAttribute('data-tap-details')) {host.tapDetails = target.checked;surface?.configure({tapDetails:host.tapDetails});}
  else if (target.hasAttribute('data-catalog-expansion')) host.catalog.expansion = target.value;
  else if (target.hasAttribute('data-catalog-owner')) host.catalog.catalogOwner = target.value;
  else if (target.hasAttribute('data-sandbox-actor')) return switchManualViewer(target.value);
  else if (target.hasAttribute('data-sandbox-active')) {if (host.busy) return renderShell();admin({type:'sandboxSelectActiveSeat',targetSeat:target.value});}
  else if (target.hasAttribute('data-opponent-control')) {host.opponentControl = target.value;return prepared(() => startMatch('sandbox'));}
  // The tutorial picked is read now: prepared() redraws the options before it starts, and that sets the select back
  // to the tutorial still running.
  else if (target.hasAttribute('data-tutorial-select')) {const tutorialId = target.value;return prepared(() => startMatch('tutorial',tutorialId));}
  else {for (const id of ['player','ai']) for (const field of ['deck','user']) if (target.hasAttribute(`data-${id}-${field}`)) {
    host[`${id}${field === 'deck' ? 'DeckId' : 'UserId'}`] = target.value;
    if (field === 'deck') {const saved = host.savedDecks.find(item => `custom:${item.id}` === target.value);if (saved) host[`${id}UserId`] = saved.userId;}
    return host.screen === 'game' ? prepared(() => startMatch(host.mode === 'sandbox' ? 'sandbox' : 'ai')) : renderShell();}return;}
  renderShell();
});
const clearPress = () => {if (press) clearTimeout(press.timer);press = null;};
root.addEventListener('pointerdown',event => {const tile = event.target.closest('.deck-tile');if (!tile || event.button !== 0) return;
  clearPress();const generation = shellGeneration;press = {x:event.clientX,y:event.clientY,timer:setTimeout(() => {if (generation !== shellGeneration || !tile.isConnected) return;
    suppressDeckClickUntil = performance.now()+800;host.deckBuilder.detailId = tile.dataset.deckCardId ?? tile.dataset.deckSummaryId;renderShell();clearPress();},480)};});
root.addEventListener('pointermove',event => {if (press && Math.hypot(event.clientX-press.x,event.clientY-press.y)>8) clearPress();});
for (const name of ['pointerup','pointercancel','pointerleave']) root.addEventListener(name,clearPress);
// The deck builder's sideways rows (its cards, and a phone's catalog) move under a plain wheel and a mouse drag.
const DECK_ROWS = '.deck-design .deck-selected,.deck-design[data-deck-view="mobile"] .deck-card-list';
attachRowScroll(root,{selector:DECK_ROWS,drag:DECK_ROWS});
// Escape is taken on the document: opening the options or closing the deck builder leaves the focus
// on <body>, and the key must still close the window or go back from there (V092-08).
document.addEventListener('keydown',event => {if (event.key === 'Escape' && !event.target.closest?.('[data-match-root]')) {
  if (host.online.confirming) {host.online.confirming = false;return renderShell();}
  if (host.debug) return closeDebug();
  // In a match with no window of the page over it, the key is the match's (its log, its pick), wherever the focus fell.
  if (host.screen === 'game' && surface && !host.options && !host.catalogOpen && !host.deckBuilder.open) return surface.escape();
  const back = escapeScreen(host.screen,{overlayOpen:host.options || host.deckBuilder.open || host.catalogOpen,named:Boolean(host.online.profile)});
  if (back) return goTo(back);
  host.options = false;host.deckBuilder.detailId = null;renderShell();}});
// Enter in the room code field joins, as its 入る does.
document.addEventListener('keydown',event => {if (event.key === 'Enter' && event.target.matches?.('[data-online-code]')) void enterRoom(true);});
// Enter in the name field keeps the name, as its 決定 does.
document.addEventListener('keydown',event => {if (event.key === 'Enter' && event.target.matches?.('[data-online-name]')) keepOnlineName();});
void finishLoginOnReturn();
window.addEventListener('pagehide',() => {markWonTutorial();clearPress();mobileViewport.dispose();archiveOnline();online?.dispose();lifecycle.dispose();surface = null;session = null;});
window.addEventListener('pageshow',event => {if (event.persisted) location.reload();});
renderShell(true);registerPwa();
// The running release, read once as the page starts (debug window).
void loadBuildRevision().then(build => {host.build = build;if (host.debug) renderShell();});

// Explicit test-mode hook: semantic commands and detached safe reads only.
if (new URLSearchParams(location.search).get('e2e') === '1') window.__SIMPLE_ZEKE_E2E__ = Object.freeze({
  start:(mode,tutorialId = 'basics',seed = 1) => {const result = startMatch(mode,tutorialId,seed);return result.ok ? {ok:true,value:session.scope()} : result;},
  // A tutorial started as a new match from one of its checkpoints (the test repository's step-by-step files).
  startFromCheckpoint:(file,checkpointId) => {const result = lifecycle.startFromCheckpoint({file,checkpointId});
    if (!result.ok) return result;host.mode = 'tutorial';host.tutorialId = file.tutorialId;attachSession(result.value);return {ok:true,value:session.scope()};},
  query:(seat = host.actor,input) => session?.port(seat).value?.query(input) ?? {ok:false,error:{code:'MATCH_UNAVAILABLE'}},
  queryAction:(input,seat = host.actor) => session?.port(seat).value?.queryAction(input),
  submit:(input,seat = host.actor) => {const result = session?.port(seat).value?.submit(input);surface?.refresh();return result;},
  sandbox:action => admin(action),scope:() => session?.scope() ?? null,tutorial:() => session?.tutorial(),
  advanceTutorial:() => {const result = session?.advanceTutorial();surface?.refresh();return result;},skipTutorial,
  refresh:() => surface?.refresh(),switchViewer:switchManualViewer
});
