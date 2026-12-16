import { CARD_ART } from '../data/card-art.generated.js';
import { CARD_ART_THUMB } from '../data/card-art-thumb.js';
import { wireframeBoardHtml, wireframeStatusHtml } from './wireframe/board-view.js';
import { wireframeControlsHtml } from './wireframe/controls-view.js';
import { abilityBadgeDefinition } from '../data/ability-badges.js';
import { selectionRequestHtml, selectionEyeHtml, isBoardPick, isBoardSlotRequest, isSinglePick, requestTitle } from './choice-read-view.js';
import { requiredSelectionRequest } from '../game/runtime/selection-contract.js';
import { validSelectionAnswer } from '../game/runtime/selection-contract.js';
import { runtimeLogHtml, runtimeResultHtml } from './runtime-log-view.js';
import { zoneNames } from './runtime-log-rows.js';
import { openingHtml, openingPhase } from './opening-view.js';
import { cardEffectHtml } from '../ui/ability-help.js';
import { abilityTextHtml } from '../ui/ability-help.js';
import { cardArtProfile } from '../data/card-art-profiles.js';
import { runtimeComponentRowsHtml } from '../ui/runtime-components.js';
import { tutorialNavigator } from '../data/navigator-assets.js';
import { guideQuoteHtml } from './guide.js';
import { effectFocus, effectTextHtml } from './effect-flow.js';
import { panelHeadHtml } from './cyber-panel.js';
import { userDetailHtml } from './user-detail-view.js';

const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const colorClass = color => ({ 赤: 'red', 黄: 'yellow', 紫: 'purple', 青: 'blue', 橙: 'orange', 黒: 'black', 緑: 'green' })[color] ?? 'neutral';

// The small picture everywhere but the card detail and its enlarged picture (original), which take the full one.
function cardArt(card, className = 'card-art-image', full = false, original = full) {
  const source = (original ? CARD_ART : CARD_ART_THUMB)[card.definition.id] ?? CARD_ART[card.definition.id];
  const profile = cardArtProfile(card.definition);
  return source ? `<img class="${className}" src="${esc(source)}" alt="" loading="lazy" decoding="async"${full ? '' : ` style="--art-focus-x:${profile.focusX}%;--art-focus-y:${profile.focusY}%;--art-zoom:${profile.zoom}"`}>`
    : `<span class="card-art-placeholder">${esc(card.definition.name.slice(0, 1))}</span>`;
}

function badges(card) {
  return `<div class="ability-badges" aria-label="公開能力">${card.computed.badges.map(item => {
    const badge = abilityBadgeDefinition(item.name);
    const label = `${badge.label}${item.value === null ? '' : `:${item.value}`}`;
    return badge.asset ? `<span class="ability-badge ability-badge-image-wrap" title="${esc(label)}"><img class="ability-badge-image" src="${esc(badge.asset)}" alt="${esc(label)}"></span>`
      : `<span class="ability-badge ability-badge-text">${esc(label)}</span>`;
  }).join('')}</div>`;
}

// What a card button reads aloud: its name first, then the numbers the face shows (the text stays its hover title).
const cardSpeech = (card, cost) => `${card.definition.name}（${card.definition.category} コスト${cost}${card.definition.atk === null ? '' : ` ATK ${card.computed.currentAtk} STR ${card.computed.currentStr}`}）`;

function runtimeCardHtml(card, zone) {
  if (card.faceDown) return `<button class="card card-back${card.interaction.targetActionIds.length ? ' targetable' : ''}" data-card-ref="${esc(card.cardRef)}" aria-label="裏向きカード"></button>`;
  const attack = card.interaction.attackReady ? ` attack-ready${card.interaction.attackStyle === 'contact' ? '-contact' : ''}` : '';
  const trends = {
    atk: Math.sign(card.computed.currentAtk - Number(card.definition.atk ?? 0)),
    str: Math.sign(card.computed.currentStr - Number(card.definition.str ?? 0))
  };
  const trend = value => value > 0 ? 'up' : value < 0 ? 'down' : 'base';
  const stats = card.definition.atk === null ? '' : `<div class="stats"><span class="stat stat-atk stat-${trend(trends.atk)}"><small>ATK</small><b>${card.computed.currentAtk}</b></span><span class="stat stat-str stat-${trend(trends.str)}"><small>STR</small><b>${card.computed.currentStr}</b></span></div>`;
  const currentCost = zone === 'hand' && card.definition.category === 'Script' ? 0 : card.computed.currentCost;
  const costTrend = currentCost < Number(card.definition.cost ?? 0) ? 'down' : currentCost > Number(card.definition.cost ?? 0) ? 'up' : 'base';
  const shield = card.interaction.securityShield ? `<span class="card-security-shield is-${card.interaction.securityShield}" aria-hidden="true"><svg viewBox="0 0 80 96"><path d="M40 4 72 17v30c0 21-13 35-32 45C21 82 8 68 8 47V17Z"/><path d="M40 12 64 22v25c0 16-9 27-24 36C25 74 16 63 16 47V22Z"/><path d="M40 17v61M22 47h36"/></svg></span>` : '';
  return `<button class="card color-${colorClass(card.definition.color)}${card.status.sleep ? ' sleep' : ''}${card.status.residentActive ? ' resident-active' : ''}${attack}${card.interaction.securityGuard ? ' security-guard' : ''}${card.interaction.selected ? ' selected' : ''}${card.interaction.targetActionIds.length ? ' targetable' : ''}" data-card-ref="${esc(card.cardRef)}" data-card-id="${esc(card.definition.id)}" data-seat="${esc(card.controllerSeat)}" data-category="${esc(card.definition.category)}" data-zone="${esc(zone)}" aria-label="${esc(cardSpeech(card, currentCost))}" title="${esc(card.definition.text)}"><div class="card-top"><span class="cost cost-${costTrend}" data-vfx-anchor="hand-cost" data-owner="${esc(card.controllerSeat)}">${currentCost}</span><span class="category">${esc(card.definition.category)}</span></div><div class="card-visual ${CARD_ART[card.definition.id] ? 'has-art' : 'no-art'}">${cardArt(card)}</div><strong class="card-name">${esc(card.definition.name)}</strong>${badges(card)}<p class="card-rules-preview">${esc(card.definition.text)}</p>${card.mounted.length ? `<div class="mounted">LAYER ${card.mounted.length + 1}</div>` : ''}${stats}${shield}</button>`;
}

// A name that wraps is set so its two lines fit the name band (two lines need a little more than two font sizes, so at
// most .49u), and a longer one smaller still: the band holds about 16 full-width characters (half-width ones count half).
const nameSize = name => { const width = [...String(name ?? '')].reduce((sum, ch) => sum + (/[\x20-\x7e]/.test(ch) ? .55 : 1), 0); return width <= 8.5 ? null : Math.min(.49, .5625 * 16 / width); };
// A hand card as a picture, for the opening screen (opening-view.js): the screen's own button carries the press; a card
// to pick is lit as a board target, a picked one marked as on the board.
const cardPicture = (card, { lit = false, picked = false } = {}) => runtimeCardHtml(card, 'hand')
  .replace('<strong class="card-name">', card.faceDown || nameSize(card.definition?.name) === null ? '<strong class="card-name">' : `<strong class="card-name" style="font-size:calc(var(--u) * ${nameSize(card.definition.name).toFixed(3)})">`).replace(/^<button class="card /, `<span class="card ${lit ? 'request-target ' : ''}${picked ? 'selected ' : ''}`).replace(/<\/button>$/, '</span>').replace(/ data-card-ref="[^"]*"/, '');

function zoneHtml(seat, zone) {
  const limit = seat.user[`${zone}Limit`];
  const cards = new Map(seat[zone].cards.map(card => [card.faceDown ? card.slot : card.location.position, card]));
  return `<section class="zone zone-${zone}" data-seat="${esc(seat.seatId)}" data-zone="${zone}" data-zone-capacity="${limit}"><header>${zone.toUpperCase()}<small>${seat[zone].cards.length}/${limit}</small></header><div class="zone-cards" style="--zone-capacity:${Math.max(1, limit)}">${Array.from({ length: limit }, (_, index) => {
    const card = cards.get(index + 1);
    return `<div class="board-slot ${card ? 'occupied' : 'vacant'}" data-seat="${esc(seat.seatId)}" data-zone="${zone}" data-slot="${index + 1}">${card ? runtimeCardHtml(card, zone) : `<span class="slot-label">${zone.toUpperCase()} ${index + 1}<small>EMPTY</small></span>`}</div>`;
  }).join('')}</div></section>`;
}

function sideHtml(seat, viewerSeat) {
  const opponent = seat.seatId !== viewerSeat;
  const count = (zone, label) => `<span class="zone-count-tag" data-count-zone="${zone}" data-count-seat="${esc(seat.seatId)}" aria-hidden="true"><small>${label}</small><b>${seat[zone].count ?? seat[zone].cards.length}</b></span>`;
  const admin = zone => `<button class="admin-zone-button" data-runtime-zone="${zone}" data-seat="${esc(seat.seatId)}"><span>${zone === 'trash' ? 'ゴミ箱' : 'レジストリ'}</span><b>${seat[zone].cards.length}</b>${zone === 'trash' ? count('trash', 'TRASH') + count('ban', 'BAN') : count('registry', 'REGISTRY')}</button>`;
  return `<section class="side ${opponent ? 'opponent' : 'human'}" data-seat="${esc(seat.seatId)}"><div class="side-head" data-fx-zone="hand" data-fx-seat="${esc(seat.seatId)}"><div><span>${opponent ? 'OPPONENT' : 'YOU'}</span><strong>${esc(seat.user.name)}</strong></div><div class="resource-line"><span>HAND ${seat.hand.count}</span><span>DECK ${seat.deck.count}</span><span>TRASH ${seat.trash.cards.length}</span></div></div>${zoneHtml(seat, opponent ? 'back' : 'front')}<div class="admin-row">${admin('trash')}<button class="fortress compact-fortress" data-runtime-profile="${esc(seat.seatId)}" data-fortress="${esc(seat.seatId)}"><strong>${esc(seat.user.name)}</strong><div class="fortress-stats"><span>STR <b>${seat.fortressStr}</b>/${seat.user.maxFortressStr}</span><span>MEM <b>${seat.memory.current}</b>/${seat.memory.max}</span></div></button>${admin('registry')}<div class="deck-stack" data-fx-zone="deck" data-fx-seat="${esc(seat.seatId)}"><span>DECK</span><b>${seat.deck.count}</b>${count('deck', 'DECK')}</div></div>${zoneHtml(seat, opponent ? 'front' : 'back')}</section>`;
}

// Choice cards show art and name only, the same on PC and mobile. The full text
// rides along hidden and opens as a peek on hover, focus or long press.
export function selectionCardHtml(card) {
  if (card.faceDown) return '<span class="runtime-selection-card face-down"><span class="choice-card-art"></span><strong class="choice-card-name">裏向きカード</strong></span>';
  const d = card.definition, cost = card.computed?.currentCost ?? d.cost;
  const atk = card.computed?.currentAtk ?? d.atk, str = card.computed?.currentStr ?? d.str;
  const peek = `<span class="peek-meta">${esc(d.category ?? '')}${cost === undefined || cost === null ? '' : ` / COST ${esc(cost)}`}</span><strong class="peek-name">${esc(d.name)}</strong>${atk === undefined || atk === null ? '' : `<span class="peek-stats">ATK ${esc(atk)} / STR ${esc(str)}</span>`}${d.text ? `<span class="peek-text">${esc(d.text)}</span>` : ''}`;
  return `<span class="runtime-selection-card"><span class="choice-card-art">${cardArt(card)}</span><strong class="choice-card-name">${esc(d.name)}</strong><span class="selection-peek-source" hidden>${peek}</span></span>`;
}

// Off-board picks list one card per row: memory in the card's hexagon, art band, stat circles stacked on the right.
export function selectionRowHtml(card) {
  const d = card.definition, cost = card.computed?.currentCost ?? d.cost;
  const atk = card.computed?.currentAtk ?? d.atk, str = card.computed?.currentStr ?? d.str;
  const hasStats = atk !== undefined && atk !== null;
  const peek = `<span class="peek-meta">${esc(d.category ?? '')}${cost === undefined || cost === null ? '' : ` / COST ${esc(cost)}`}</span><strong class="peek-name">${esc(d.name)}</strong>${hasStats ? `<span class="peek-stats">ATK ${esc(atk)} / STR ${esc(str)}</span>` : ''}${d.text ? `<span class="peek-text">${esc(d.text)}</span>` : ''}`;
  return `<span class="choice-row color-${colorClass(d.color)}"><span class="choice-row-cost">${cost === undefined || cost === null ? '-' : esc(cost)}</span><span class="choice-row-art">${CARD_ART[d.id] ? cardArt(card, 'choice-row-image') : ''}<small class="choice-row-category">${esc(d.category ?? '')}</small><strong class="choice-row-name">${esc(d.name)}</strong></span>${hasStats ? `<span class="choice-row-stats"><span class="stat stat-atk"><small>ATK</small><b>${esc(atk)}</b></span><span class="stat stat-str"><small>STR</small><b>${esc(str)}</b></span></span>` : '<span class="choice-row-stats is-empty">—</span>'}<span class="selection-peek-source" hidden>${peek}</span></span>`;
}

// While an effect asks for a pick, its card stays on screen with the clause being resolved lit.
const FLOW_DRAFT_KEYS = ['execution-targets', 'card-effect', 'execution-scope', 'effect-destination'];
function effectFlowHtml(model, presentation, request) {
  if (!request) return '';
  const source = presentation.plan
    ? FLOW_DRAFT_KEYS.includes(request.presentationKey) && visibleCards(model).find(card => !card.faceDown && card.cardRef === presentation.preview?.sourceRef)
    : model.requiredInput?.source && { faceDown: false, definition: { id: model.requiredInput.source.definitionId,
      name: model.requiredInput.source.name, text: model.requiredInput.source.text } };
  if (!source) return '';
  const d = source.definition, focus = effectFocus(d.id, d.text ?? '', request, presentation.stage);
  const step = presentation.stage && presentation.stage.index < presentation.stage.total ? `<em>${presentation.stage.index + 1} / ${presentation.stage.total}</em>` : '';
  return `<aside class="effect-flow" aria-label="処理中の効果" data-flow-card="${esc(d.id)}"><span class="effect-flow-art">${cardArt(source)}</span><div class="effect-flow-body"><header><small>処理中の効果</small>${step}</header><strong>${esc(d.name)}</strong><p>${effectTextHtml(d.text ?? '', focus)}</p></div></aside>`;
}

// A staged pick shows only the group whose turn it is, as a plain single pick.
function stagedRequest(request, stage, cards, viewerSeat) {
  if (!request || !stage || stage.index >= stage.total) return request;
  const options = request.options.filter(option => stage.optionIds.includes(option.optionId));
  const picked = options.map(option => cards.find(card => card.cardRef === option.cardRef)).filter(Boolean);
  const side = picked.length && picked.every(card => card.controllerSeat === viewerSeat) ? '自分の'
    : picked.length && picked.every(card => card.controllerSeat !== viewerSeat) ? '相手の' : '';
  const ob = picked.length && picked.every(card => /Ob/.test(card.definition.category ?? ''));
  return { ...request, options, title: `${side}${ob ? 'Obを1体' : 'カードを1枚'}選択（${stage.index + 1}/${stage.total}）`,
    constraints: { ...request.constraints, minimum: 1, maximum: 1, groups: [] } };
}

function visibleCards(model) {
  const result = [];
  const visit = card => { result.push(card); if (!card.faceDown) card.mounted.forEach(visit); };
  for (const seat of model.seats) {
    for (const zone of ['front', 'back', 'registry', 'trash', 'ban']) seat[zone].cards.forEach(visit);
    seat.hand.cards?.forEach(visit);
  }
  return result;
}

// The detail's art, inside a <picture> that holds its focus and zoom (the img inherits them). The picture lays out as
// nothing (display:contents) except in the card detail's scrolling body, where it is the art's own box and carries
// the black veil that darkens the art as the text rises (hud-skin.css).
// The small picture (already loaded for the hand and the board) stands in the frame at once and gives it its height;
// the full one is laid over it and covers it once it arrives (V11: the frame stayed empty for about a second).
function detailArtImage(card,profile) {
  if (!CARD_ART[card.definition.id]) return cardArt(card,'detail-art-image',false,true);
  const thumb = CARD_ART_THUMB[card.definition.id];
  const under = thumb && thumb !== CARD_ART[card.definition.id] ? cardArt(card,'detail-art-image detail-art-thumb',true,false).replace(' loading="lazy"','') : '';
  return `<picture class="detail-art-shade${under ? ' has-thumb' : ''}" style="--art-focus-x:${profile.focusX}%;--art-focus-y:${profile.focusY}%;--art-zoom:${profile.zoom}">${under}${cardArt(card,`detail-art-image${under ? ' detail-art-full' : ''}`,true,true)}</picture>`;
}

// Where a card is, in the rulebook's words (3. フィールド構造), as the log says it.
const detailPlace = card => card.location?.kind === 'mounted' ? 'レイヤー' : zoneNames[card.location?.zone] ?? card.location?.zone ?? '一時確認';
// What the runtime's own rows (付与・残数) leave out (V14): a mounted Code's or another lasting effect's ATK/STR, read as
// what the current values hold beyond the printed ones and the rows already listed, and an ability the card has but
// does not print and no row names (a mount's [コンタクト]).
function lastingRows(card) {
  const rows = card.computed.components ?? [], signed = value => value > 0 ? `+${value}` : String(value);
  const listed = tone => rows.filter(row => row.tone === tone).reduce((sum, row) => sum + (Number(row.value) || 0), 0);
  const note = card.mounted.length ? 'マウント・継続効果' : '継続効果';
  const extra = [];
  if (card.definition.atk !== null && card.definition.atk !== undefined) {
    const atk = card.computed.currentAtk - Number(card.definition.atk) - listed('atk'), str = card.computed.maxStr - Number(card.definition.str) - listed('str');
    if (atk) extra.push({ label: 'ATK', value: signed(atk), note, abilityName: null, tone: 'atk' });
    if (str) extra.push({ label: 'STR', value: signed(str), note, abilityName: null, tone: 'str' });
  }
  const named = new Set(rows.map(row => row.abilityName).filter(Boolean));
  for (const badge of card.computed.badges ?? []) {
    if (['BACKUP', 'LOAD'].includes(badge.name) || named.has(badge.name)) continue;
    const { label } = abilityBadgeDefinition(badge.name);
    if (String(card.definition.text ?? '').includes(`[${label}`) || String(card.definition.text ?? '').includes(`［${label}`)) continue;
    extra.push({ label, value: '', note: `付与・${note}`, abilityName: badge.name, tone: '' });
  }
  return [...rows, ...extra];
}

function detailHtml(model,presentation) {
  const inspection = presentation.inspection;
  const current = visibleCards(model).find(item => item.cardRef === model.ui.detailCardRef);
  const card = current && !current.faceDown ? current : current?.faceDown && current.controllerSeat === model.match.viewerSeat
    && inspection && inspection.cardRef === model.ui.detailCardRef && inspection.matchId === model.match.matchId
    && inspection.viewerSeat === model.match.viewerSeat && inspection.revision === model.match.revision
    ? {...inspection,mounted:[]} : null;
  if (!card) return '';
  // A card with no ATK/STR (a spell, a Code) shows none, a card off the field no sleep/standby, and no empty class row (V12).
  const statless = card.definition.atk === null || card.definition.atk === undefined;
  const onField = ['front', 'back'].includes(card.location?.zone) && card.location?.kind !== 'mounted';
  const classes = card.definition.classes ?? [];
  const profile = cardArtProfile(card.definition);
  const art = `<${CARD_ART[card.definition.id] ? 'button data-runtime-art="'+esc(card.cardRef)+'"' : 'div'} class="detail-art color-${colorClass(card.definition.color)} art-${profile.orientation} ${CARD_ART[card.definition.id] ? 'has-art' : ''}">${detailArtImage(card,profile)}<span>ARTWORK / EXPAND</span><small>${esc(card.definition.id)}</small></${CARD_ART[card.definition.id] ? 'button' : 'div'}>`;
  // The frame takes the card's color; everything else wears the shared panel look. The head and the card's name
  // stay put at the top; the art and the text below them scroll (.detail-body; 文豪, 2026-11-07: 「固定に変えていく」).
  return `<aside class="r2-detail cp-panel cp-card" data-card-color="${colorClass(card.definition.color)}" data-card-id="${esc(card.definition.id)}" aria-label="カード詳細">${panelHeadHtml({ eyebrow: 'CARD INSPECTOR', sub: esc(card.definition.id), title: 'カード詳細', close: 'data-close-detail', closeLabel: 'カード詳細を閉じる' })}<div class="detail-heading"><span>${esc(card.definition.category)} / COST ${card.computed.currentCost}</span><h2>${esc(card.definition.name)}</h2></div><div class="detail-body" data-patch-keep="style">${art}<section class="card-inspector"><dl class="detail-grid"><div class="detail-location"><dt>場所</dt><dd>${esc(detailPlace(card))}</dd></div>${onField ? `<div class="detail-state"><dt>状態</dt><dd>${card.status.sleep ? 'スリープ' : 'スタンバイ'}${card.status.residentActive ? ' / レジデント' : ''}</dd></div>` : ''}${statless ? '' : `<div class="detail-atk"><dt>ATK</dt><dd>${card.computed.currentAtk}</dd></div><div class="detail-str"><dt>STR</dt><dd>${card.computed.currentStr} / ${card.computed.maxStr}${card.status.damage ? ` / ダメージ${card.status.damage}` : ''}</dd></div>`}${classes.length ? `<div class="detail-class"><dt>クラス</dt><dd>${classes.map(name => `<span class="detail-class-tag">${esc(name)}</span>`).join('')}</dd></div>` : ''}</dl><section class="detail-section effect-text-section"><h3>効果テキスト</h3><p class="card-effect-copy">${cardEffectHtml(card.definition.text || '効果なし')}</p></section><section class="detail-section runtime-detail-section"><h3>付与・残数</h3>${runtimeComponentRowsHtml(lastingRows(card),esc)}</section><section class="detail-section layer-detail-section"><h3>レイヤー ${card.mounted.length+1}</h3><ol>${[card,...card.mounted].map((layer,index) => `<li class="layer-${index === 0 ? 'top' : layer.location?.role ?? 'layered'}"><b>L${index+1}</b><span>${esc(layer.definition.name)}</span><small>${esc(layer.definition.category)}</small></li>`).join('')}</ol></section></section></div></aside>`;
}

// mountCard puts the card under another Ob: マウント, not a second 実行 beside executeCard (文豪, 2026-11-03, M1).
const ACTION_LABELS = { attack: '攻撃', executeCard: '実行', executeSpell:'スペル実行',mountCard:'マウント',setScript:'Scriptとして設置',executeRegistry:'レジストリから実行',activateCardEffect:'効果起動',executeLayered: 'レイヤード実行', install: 'インストール', activateScript: '起動', redeploy: '再実行', recoverRegistry: '回収', restSecurity: 'スリープ' };
export const actionTypeOf = action => action?.kind === 'fixed' ? action.action.type : action?.actionType;
// Hand cards always show the same routes for their category; the runtime decides which are live.
const handRoutes = category => category === 'Sp' ? ['executeSpell', 'install']
  : ['P-in', 'Plugin'].includes(category) ? ['install'] : ['executeCard', 'install'];
export const handCard = (model, cardRef) => model.seats.find(seat => seat.seatId === model.match.viewerSeat)
  ?.hand.cards.find(card => card.cardRef === cardRef) ?? null;

// Player-facing copy for the runtime's block codes. The codes come from the engine's checks.
export const BLOCK_MESSAGES = {
  NOT_YOUR_TURN: '自分のターンではありません', INPUT_PENDING: '選択の処理中です', RESOLVING: '処理中です',
  MATCH_FINISHED: '対戦は終了しています', TUTORIAL_LOCKED: 'チュートリアルの進行中です',
  SYMBOL_MISSING: 'シンボル不足で実行できません', MEMORY_SHORT: 'メモリ不足で実行できません',
  ZONE_FULL: '置ける枠がありません', ZONE_RESTRICTED: 'この枠には置けません',
  PLUGIN_INSTALL_ONLY: 'P-inはインストール専用です', EXECUTION_FORBIDDEN: 'このカードは実行できません',
  LAYERED_ONLY: 'レイヤード実行が必要です', SPELL_ACCESS_DENIED: '今はこのスペルを使えません',
  PLACEMENT_COST_UNMET: '配置コストが足りません', REGISTRY_ACTION_USED: 'このターンのレジストリ操作は使用済みです',
  NO_VALID_TARGET: '対象または置き場所がありません'
};
export function actionBlock(model, cardRef, type) {
  const general = model.actionBlocks?.general;
  return general ? { code: general } : model.actionBlocks?.cards.find(block => block.cardRef === cardRef && block.actionType === type) ?? null;
}
export const blockMessage = block => BLOCK_MESSAGES[block?.code] ?? '今は使えません';

// The tutorial step asks the player to try this card's play (its play button in the step's focus): the popup's button
// and a drop of the card on the board both say why it cannot work and move the step on.
export const tutorialTriesPlay = (tutorial, card) => !tutorial?.flow?.complete
  && (tutorial?.presentation?.focus ?? []).some(focus => focus.kind === 'button' && focus.button === 'play' && focus.cardId === card?.definition?.id);

function operationsHtml(model, presentation) {
  // While a draft or required choice is open, its dialog is the only place to confirm.
  if (presentation.plan || presentation.request || model.requiredInput) return '';
  const card = visibleCards(model).find(item => item.cardRef === model.ui.selectedCardRef);
  const inHand = card && handCard(model, card.cardRef);
  if (!card || !inHand && !card.interaction.sourceActionIds.length) return '';
  const actions = card.interaction.sourceActionIds.map(id => model.legalActions.find(action => action.actionId === id)).filter(Boolean);
  const live = action => `<button data-action-id="${esc(action.actionId)}">${esc(ACTION_LABELS[actionTypeOf(action)] ?? actionTypeOf(action))}</button>`;
  const routes = inHand ? handRoutes(card.definition.category) : [];
  // A tutorial step that asks the player to try a play that cannot work keeps that button pressable:
  // pressing it says why (surface-clicks.js, data-tutorial-try) and moves the tutorial on.
  const tryFocus = tutorialTriesPlay(presentation.tutorial, card);
  const fixed = routes.map(type => {
    const action = actions.find(item => actionTypeOf(item) === type);
    const block = action ? null : actionBlock(model, card.cardRef, type);
    if (action) return live(action).replace('<button ', `<button data-route="${type}" `);
    const tryIt = tryFocus && ['executeCard', 'executeSpell'].includes(type) && block?.code;
    // The tried button carries no hover text: the guide says why once it is pressed (文豪, 2026-11-03, D1b).
    // Read aloud as a try, since it is pressable though it looks blocked (文豪, 2026-11-03, M7).
    return `<button ${tryIt ? `aria-disabled="true" aria-label="${esc(ACTION_LABELS[type])}を試す" data-tutorial-try="${esc(block.code)}"` : 'disabled aria-disabled="true"'} data-route="${type}" data-block-code="${esc(block?.code ?? '')}"${tryIt ? '' : ` title="${esc(blockMessage(block))}"`}>${esc(ACTION_LABELS[type])}</button>`;
  }).join('');
  // Every button names its route, so a tutorial step can point at the one it asks for (surface-layout.js).
  const extra = actions.filter(action => !routes.includes(actionTypeOf(action))).map(action => live(action).replace('<button ', `<button data-route="${esc(actionTypeOf(action))}" `)).join('');
  return `<aside class="r2-popup" aria-label="カード操作" data-card-id="${esc(card.faceDown ? '' : card.definition.id)}"><strong>${esc(card.faceDown ? '裏向きカード' : card.definition.name)}</strong><div>${fixed}${extra}</div></aside>`;
}

function uniqueHtml(model,presentation) {
  const seat = model.seats.find(seat => seat.seatId === presentation.uniqueSeat);
  if (!seat) return '';
  const activate = seat.seatId === model.match.viewerSeat && model.legalActions.find(item => item.kind === 'fixed' && item.action.type === 'activateAbility');
  return `<aside class="r2-modal unique-effect-modal" role="dialog" aria-label="ユーザー能力"><section class="cp-panel cp-user">${panelHeadHtml({ eyebrow: 'USER EFFECT', sub: 'ABILITY.SYS', title: esc(seat.user.abilityName), close: 'data-runtime-unique-close', closeLabel: 'ユーザー能力を閉じる' })}<p>${abilityTextHtml(seat.user.abilityText)}</p><dl class="detail-grid"><div><dt>STR</dt><dd>${seat.fortressStr}/${seat.user.maxFortressStr}</dd></div><div><dt>MEM</dt><dd>${seat.memory.current}/${seat.memory.max}</dd></div></dl><section class="detail-section runtime-detail-section"><h3>付与・残数</h3>${runtimeComponentRowsHtml([...(seat.abilityStatus?.protect ? [{label:"プロテクト",value:`残り${seat.abilityStatus.protect}回`,note:"残数",abilityName:"PROTECT",tone:""}] : []),...(seat.abilityStatus?.backup ? [{label:"バックアップ",value:`残り${seat.abilityStatus.backup}回`,note:"付与分",abilityName:"BACKUP",tone:""}] : []),...(seat.user.abilityKey === "turbo" ? [{label:seat.user.abilityName,value:seat.abilityStatus?.turboUsed ? "使用済" : "残り1回",note:seat.turboActive ? "このターン起動中" : "対戦中",abilityName:null,tone:""}] : [])],esc)}</section><section class="detail-section"><h3>インシデント</h3><p>${(seat.user.incidents ?? []).map(value => `${value}${seat.incidents?.includes(value) ? '（使用済）' : ''}`).join(' / ')}</p></section>${activate ? `<button class="unique-effect-button is-available" data-action-id="${esc(activate.actionId)}">起動</button>` : ''}</section></aside>`;
}
// A finished tutorial keeps its closing line on screen with one way on: [次へ] to the end screen, where the guide leaves.
// A move refused by the tutorial shows its reason (flow.error) under the line.
function guideHtml(tutorial) {
  if (!tutorial?.presentation || tutorial.ended) return '';
  // Waiting while the opponent's script plays (its next line comes once it is done): nothing stays.
  // [チュートリアルをスキップ] is in the match options, not on the guide (文豪, 2026-11-04: 誤爆が多い).
  if (tutorial.waiting) return '';
  const complete = tutorial.flow.complete === true;
  const {presentation,flow} = tutorial, navigator = tutorialNavigator(flow.tutorialId);
  // Put away (a tap on its line, until the next step: runtime-match-surface.js, tapGuide) or tucked
  // ([▾ 隠す] on a line only to read): only the speaker's tab stays, and brings the line back (文豪, 2026-11-07,
  // セリフ退避). It is not a .live-guide: the guide is not on screen.
  if (tutorial.away || tutorial.tucked) return `<button class="live-guide-tab" data-runtime-guide-back aria-label="${esc(presentation.speaker)}のセリフをもう一度出す">▴ ${esc(presentation.speaker)}</button>`;
  // A step that asks for a move (no [次へ] on its last page) or to press something.
  const move = !complete && !presentation.intro && !(presentation.expect?.type === 'advance' && !presentation.expect.press);
  // Pages (runtime-match-surface.js): the step's own button only on the last page.
  const page = tutorial.page ?? { index: 0, count: 1, last: true, text: presentation.text, pending: false };
  // The speaker's name heads the frame with the buttons (live.css: one line on a PC, the buttons under the name where
  // the line is too short; a column at the right on a phone), so neither covers the other.
  // A speaker with no portrait gets the first letter of the name in the square instead.
  const portrait = navigator?.src ? `<img src="${esc(navigator.src)}" alt="${esc(presentation.speaker)}の立ち絵" style="object-position:${esc(navigator.objectPosition ?? 'center top')}">`
    : `<span class="live-guide-noportrait" aria-hidden="true">${esc([...String(presentation.speaker ?? '')][0] ?? '')}</span>`;
  // Where the script asks for an ability's icon (presentation.icons), it follows the ability's name in the line, as in the log.
  const iconed = html => (presentation.icons ?? []).reduce((line, name) => {
    const badge = abilityBadgeDefinition(name);
    return badge.asset ? line.replaceAll(`『${esc(name)}』`, `『${esc(name)}<img class="live-guide-kw" src="${esc(badge.asset)}" alt="${esc(badge.label)}">』`) : line;
  }, html);
  // A step whose line says to press 『開始』 names its [次へ] so, from its focus's label (文豪, 2026-11-03, 案の1).
  const advance = presentation.focus?.find(focus => focus.kind === 'action' && focus.action === 'tutorial-advance')?.label ?? '次へ';
  const text = (presentation.parts ?? [page.text]).map(part => typeof part === 'string' ? guideQuoteHtml(iconed(esc(part))) :`<ruby>${esc(part.ruby)}<rt>${esc(part.rt)}</rt></ruby>`).join('');
  return `<aside class="r2-guide live-guide" aria-label="チュートリアル"${page.pending ? ' data-paging="pending"' : ''} data-guide-page="${page.index + 1}/${page.count}" data-tutorial-step="${flow.introComplete ? `${flow.tutorialId}:${flow.index}` : `intro:${flow.introIndex}`}"><div class="live-guide-cast">${portrait}</div><div class="live-guide-speech"><div class="live-guide-head"><strong class="live-guide-name">${esc(presentation.speaker)}</strong><nav>${move ? '' : '<button class="live-guide-tuck" data-runtime-guide-tuck aria-label="セリフを隠して盤面を見る">▾ 隠す</button>'}${page.count > 1 ? `<small class="live-guide-page" aria-label="${page.index + 1}ページ目／全${page.count}ページ">${page.index + 1}/${page.count}</small>` : ''}<span class="live-guide-turn">${page.index > 0 ? '<button class="live-guide-prev" data-runtime-guide-prev>◂ 戻る</button>' : ''}${page.pending ? '' : !page.last ? '<button class="live-guide-next" data-runtime-guide-next>次へ ▸</button>' : complete ? '<button class="live-guide-next" data-runtime-tutorial-finish>次へ ▸</button>' : presentation.intro || presentation.expect?.type === 'advance' && !presentation.expect.press ? `<button class="live-guide-next" data-runtime-tutorial-next>${esc(advance)} ▸</button>` : ''}</span></nav></div><div class="live-guide-text" tabindex="0" role="region" aria-label="チュートリアルのセリフ" aria-live="polite"><p>${text}</p>${(flow.error || tutorial.note) && !complete ? `<p class="live-guide-error" role="alert">${esc(flow.error || tutorial.note)}</p>` : ''}</div></div></aside>`;
}
function artHtml(model,presentation) {
  const card = visibleCards(model).find(card => !card.faceDown && card.cardRef === presentation.artRef)
    ?? (presentation.inspection?.cardRef === presentation.artRef ? presentation.inspection : null);
  return card ? `<aside class="art-preview-overlay" role="dialog" aria-label="カード画像"><button data-runtime-art-close>閉じる</button>${cardArt(card,'art-preview-image',true)}</aside>` : '';
}
function requiredInputHtml(input, cards = []) {
  if (!input) return '';
  // The other side's choice shows on the board itself; no waiting dialog over it (文豪, 2026-11-02:
  // 「相手ターン中の「相手処理中」系の表示、見てわかるから不要」).
  if (input.canAnswer === false) return '';
  return `<aside class="effect-modal" data-selection-purpose="required">${selectionRequestHtml(requiredSelectionRequest(input), { cards, cardHtml: selectionCardHtml, rowHtml: selectionRowHtml })}${input.optional ? `<button data-choice-id="${esc(input.choiceId)}" data-decline>選ばない</button>` : ''}</aside>`;
}

export function runtimeGameRegions(model, presentation = {}, { includeRuntime = true, includeLocal = null } = {}) {
  const viewer = model.seats.find(seat => seat.seatId === model.match.viewerSeat);
  const opponent = model.seats.find(seat => seat.seatId !== model.match.viewerSeat);
  if (!viewer || !opponent) return null;
  const wants = name => includeLocal === null || includeLocal.includes(name);
  const layout = presentation.view === 'mobile' ? 'mobile' : 'desktop';
  const wireframe = presentation.boardStyle === 'wireframe';
  const viewedZone = wants('drawer') && presentation.zoneView
    ? model.seats.find(seat => seat.seatId === presentation.zoneView.seatId) : null;
  const zoneNames = {trash:'ゴミ箱',registry:'レジストリ',ban:'BAN'};
  const zoneTabs = viewedZone ? `<nav class="wf-zone-tabs">${Object.entries(zoneNames).map(([zone,label])=>`<button data-runtime-zone="${zone}" data-seat="${esc(viewedZone.seatId)}" aria-pressed="${zone===presentation.zoneView.zone}">${label}</button>`).join('')}</nav>` : '';
  const ownerTabs = viewedZone ? `<nav class="wf-owner-tabs">${[viewer,opponent].map(seat=>`<button data-runtime-zone="${presentation.zoneView.zone}" data-seat="${esc(seat.seatId)}" aria-pressed="${seat===viewedZone}">${seat===viewer?'自分':'相手'}</button>`).join('')}</nav>` : '';
  // Both boards browse zones the same way: zone tabs, then own/opponent tabs.
  const drawer = viewedZone ? `<aside class="wf-drawer cp-panel" aria-label="${esc(presentation.zoneView.zone)}">${panelHeadHtml({ eyebrow: 'ZONE ACCESS', sub: 'REF.SYS', title: '領域参照', close: 'data-runtime-zone-close', closeLabel: '領域参照を閉じる' })}<div class="wf-reference-body">${zoneTabs}<section>${ownerTabs}<div class="admin-card-list">${viewedZone[presentation.zoneView.zone].cards.map(card => runtimeCardHtml(card, presentation.zoneView.zone)).join('') || '<p>カードなし</p>'}</div></section></div></aside>` : '';
  const activation = includeRuntime ? model.legalActions.find(item => item.kind === 'fixed' && item.action.type === 'activateAbility') : null;
  const uniqueButton = includeRuntime ? `<button class="unique-effect${activation ? ' is-available' : ''}" data-runtime-unique="${esc(viewer.seatId)}" aria-label="固有効果 ${esc(viewer.user.abilityName)}${activation ? '（起動できる）' : ''}">${activation && presentation.effectsEnabled ? `<span class="unique-particles">${'<i></i>'.repeat(13)}</span>` : ''}<span class="unique-effect-copy"><span class="unique-effect-eyebrow">UNIQUE EFFECT</span><strong class="unique-effect-name">${esc(viewer.user.abilityName)}</strong></span></button>` : '';
  const request = wants('selection') ? stagedRequest(presentation.request, presentation.stage, visibleCards(model), model.match.viewerSeat) : null;
  const flow = presentation.collapsed || !wants('selection') ? '' : effectFlowHtml(model, presentation, request);
  const selected = wants('selection') ? presentation.selection : null;
  // A single pick is decided by the pick itself, so it has no confirm button.
  const instant = request && isSinglePick(request) && !presentation.plan?.completion;
  const canConfirm = presentation.plan?.completion || request && validSelectionAnswer(request, selected ?? {requestId:request.requestId,optionIds:[],allocation:[]});
  // A board pick acts on the click itself, so it only needs a short prompt over the board.
  // Required choices use it too; an optional one offers 選ばない instead of 戻る.
  const boardPick = request && isBoardPick(request, presentation.interactionRequest);
  const decline = !presentation.plan && model.requiredInput?.optional;
  // A card that can also be set as a Script: the bar picks the way, and the board lights only its slots (H3).
  const modes = boardPick && presentation.placementMode ? `<span class="board-pick-modes" role="group" aria-label="置き方">${[['card', 'Obとして配置'], ['script', 'Scriptとして設置']]
    .map(([mode, label]) => `<button data-runtime-place-mode="${mode}" aria-pressed="${presentation.placementMode === mode}">${label}</button>`).join('')}</span>` : '';
  // A card placed by an effect (H2): one short line, the title and the card (the choice's `placing`), no instruction
  // (文豪, 2026-11-05: less explaining on the board); the own Obs to mount it under wear 「マウント」 on the board.
  const placing = boardPick && !presentation.plan && model.requiredInput?.choiceId === request.requestId ? model.requiredInput.placing ?? null : null;
  const placingName = placing ? placing.label ?? placing.preview?.name ?? '' : '';
  const stacks = boardPick && request.options.some(option => option.kind === 'destination' && option.cardRef);
  const prompt = placing ? '' : stacks ? '明るいマスか、「マウント」のカードを選択' : isBoardSlotRequest(request) ? '盤面の明るいマスを選択' : '盤面で光っている対象を選択';
  // On the board the flow floats clear of the targets; in a dialog it heads the options.
  // The opening's own screen takes its redraw pick (opening-view.js); no popup over it.
  const openingPick = request?.presentationKey === 'opening-mulligan' && openingPhase(model);
  const selection = !wants('selection') ? null : openingPick ? '' : (boardPick ? flow : '') + (boardPick
    ? `<aside class="board-pick-guide" role="status" data-request-id="${esc(request.requestId)}"><strong>${esc(requestTitle(request))}${placingName ? `：<b>${esc(placingName)}</b>` : ''}</strong>${prompt ? `<span>${prompt}</span>` : ''}${modes}${presentation.plan ? '<button data-runtime-back>戻る</button>' : ''}${decline ? '<button data-runtime-decline>選ばない</button>' : ''}</aside>`
    : wants('selection') && (request || presentation.plan?.completion)
    ? presentation.collapsed ? `<button class="runtime-selection-reopen" data-selection-collapse aria-label="選択画面を開く">${selectionEyeHtml()}</button>`
      : `<aside class="effect-modal" data-selection-purpose="${presentation.plan ? 'draft' : 'required'}">${request ? selectionRequestHtml(request, { cards: visibleCards(model), answer: selected,
        cardHtml: selectionCardHtml, rowHtml: selectionRowHtml, lead: flow }) : '<section class="effect-dialog"><h2>操作を確定</h2></section>'}<nav>${instant ? '' : `<button data-runtime-confirm ${canConfirm ? '' : 'disabled'}>${presentation.plan?.completion ? '実行' : presentation.plan ? '次へ' : '確定'}</button>`}${model.requiredInput?.optional && !presentation.plan ? '<button data-runtime-decline>選ばない</button>' : ''}<button data-runtime-back>戻る</button></nav></aside>`
    : requiredInputHtml(model.requiredInput, visibleCards(model)));
  const hand = includeRuntime ? viewer.hand.cards.map((card, index) => {
    // The fan tilts and sinks no further than a six-card hand's ends (12.5°): a long hand's end cards stayed
    // pressable only as slivers (文豪, 2026-11-07, スクロール A).
    const offset = index - (viewer.hand.count - 1) / 2, fan = Math.max(-2.5, Math.min(2.5, offset));
    return `<div class="hand-card" style="--hand-rotate:${fan * 5}deg;--hand-sink:calc(var(--u) * ${Math.abs(fan) * .3125})">${runtimeCardHtml(card, 'hand')}</div>`;
  }).join('') : '';
  return {
    layout,
    // Only the board differs between the two styles; the HUD around it is shared.
    board: includeRuntime ? wireframe ? wireframeBoardHtml(model, uniqueButton) : `<div class="r2-board"><div class="r2-board-fit"><div class="battle-board">${sideHtml(opponent, model.match.viewerSeat)}${sideHtml(viewer, model.match.viewerSeat)}</div></div></div>` : null,
    // The user windows sit in screen space, so the classic board carries them with the HUD.
    console: includeRuntime ? wireframeControlsHtml(model) + (wireframe ? '' : wireframeStatusHtml(viewer, true, uniqueButton) + wireframeStatusHtml(opponent, false)) : null,
    hand: includeRuntime ? `<section class="r2-hand" aria-label="自分の手札 ${viewer.hand.count}枚"><div class="r2-hand-scroll hand-scroll" data-patch-keep="data-more">${hand}</div></section>` : null,
    handToggle: includeRuntime ? '' : null,
    drawer: wants('drawer') ? drawer : null,
    detail: wants('detail') ? detailHtml(model,presentation) : null,
    unique: wants('unique') ? uniqueHtml(model,presentation) : null,
    profile: wants('profile') ? presentation.profileSeat ? userDetailHtml(model,presentation.profileSeat) : '' : null,
    art: wants('art') ? artHtml(model,presentation) : null,
    opening: wants('opening') ? openingHtml(model, presentation.opening ?? {}, { cardHtml: cardPicture }) : null,
    guide: wants('guide') ? guideHtml(presentation.tutorial) : null,
    popup: wants('popup') ? operationsHtml(model,presentation) : null,
    selection,
    log: wants('log') ? model.ui.logOpen ? runtimeLogHtml(presentation.log ?? [], model.match.viewerSeat) : '' : null,
    // An online match has no rematch (design §14.1).
    menu: wants('menu') ? model.ui.menuOpen ? `<aside class="r2-modal" role="dialog" aria-label="メニュー"><section><button data-runtime-menu>閉じる</button>${presentation.online ? '' : '<button data-runtime-rematch>再戦</button>'}<button data-runtime-title>ホームに戻る</button></section></aside>` : '' : null,
    // A tutorial reaches the end screen once its closing line is read (its [次へ]); a match as soon as it is finished.
    // An online end screen closed with 閉じる leaves the board to look at.
    result: wants('result') ? presentation.tutorial ? presentation.tutorial.ended ? runtimeResultHtml(model.match, { tutorial: true }) : ''
      : presentation.online && presentation.resultDismissed ? '' : runtimeResultHtml(model.match, { online: presentation.online ?? null }) : null
  };
}

const regionHost = (name, html, className = '') => `<div data-live-region="${name}"${className ? ` class="${className}"` : ''}>${html}</div>`;

export function runtimeGameHtml(model, presentation = {}) {
  const regions = runtimeGameRegions(model, presentation);
  if (!regions) return '';
  return `<main class="r2-runtime-view r2-wireframe-view${presentation.boardStyle==='wireframe'?'':' r2-classic-board'}" data-layout="${regions.layout}" data-revision="${model.match.revision}">${regionHost('board', regions.board, 'r2-stage')}${regionHost('console', regions.console, 'r2-tools-host')}${regionHost('hand', regions.hand, 'r2-hand-host')}${regionHost('hand-toggle', regions.handToggle, 'r2-region-host')}${['drawer','detail','unique','profile','art','guide','popup','selection','opening','log','menu','result'].map(name => regionHost(name, regions[name], `r2-region-host r2-region-${name}`)).join('')}</main>`;
}
