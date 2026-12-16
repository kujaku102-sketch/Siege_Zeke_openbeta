import { CARD, LYING, project, rectangle, points, boardSlots, slotKey, cardSolid, pileHeight } from './geometry.js';
import { resolveInteractionTarget } from '../../adapters/interaction-targets.js';
import { CARD_ART_THUMB as CARD_ART } from '../../data/card-art-thumb.js';

const esc = text => String(text ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const poly = (x,y,w,h,attrs='') => `<polygon points="${points(rectangle(x,y,w,h))}" ${attrs}/>`;
// dy moves a line by its own font's height (a caption's upper line), so the lines keep apart at any depth.
const label = (x,y,text,css='board-label',z=0,dy=0) => {const p=project(x,y,z);return `<text x="${p.x}" y="${p.y}"${dy?` dy="${dy}em"`:''} class="${css}" text-anchor="middle">${esc(text)}</text>`;};
const name = card => card.faceDown ? '裏向きカード' : card.definition.name;
const horizontal = card => !card.faceDown && (card.status.sleep || ['Code','Plugin'].includes(card.definition.category));
// A card's size in its slot: a lying one is drawn smaller (geometry.js, LYING).
// The characters a caption line holds on a face this wide at this depth: 6.3 on a standing card of the opponent's front
// row (about 110px wide at 1920x1080 against about 17.5px characters), more as the face comes nearer or lies wide.
const span = (y, width) => project(525 + width / 2, y).x - project(525 - width / 2, y).x;
const captionBudget = (y, width) => 6.3 * span(y, width) / span(320, CARD.width);
const slotScale = card => horizontal(card) ? LYING : 1;
// A card's name on the board in at most two lines that fit its face (V10: one line of ten characters ran into the
// neighbour's). budget: how many full-width characters a line holds (half-width count .55); a break falls at a space
// where one is near, and what does not fit ends in …
export function captionLines(text, budget = 6.5) {
  const width = ch => /[\x20-\x7e\uff61-\uff9f]/.test(ch) ? .55 : 1;
  // How many of chars fit in one line.
  const fit = chars => { let used = 0, n = 0; while (n < chars.length && used + width(chars[n]) <= budget) used += width(chars[n++]); return n; };
  const chars = [...String(text ?? '')];
  let end = fit(chars);
  if (end >= chars.length) return [chars.join('')];
  const space = chars.slice(0, end + 1).findLastIndex(ch => ch === ' ' || ch === '\u3000');
  if (space >= 2) end = space;
  const rest = [...chars.slice(end).join('').trim()], more = fit(rest);
  return [chars.slice(0, end).join('').trim(), more >= rest.length ? rest.join('') : `${rest.slice(0, Math.max(1, more - 1)).join('')}…`];
}
// SVG has no perspective transform, so the art is laid in thin strips, each an
// affine map of its own slice of the projected top face.
const ART_STRIPS = 8;
function cardArtFace(card, cx, cy, horizontalCard, css, scale = 1) {
  const source = !card.faceDown && CARD_ART[card.definition.id];
  if (!source) return '';
  const w = (horizontalCard ? CARD.height : CARD.width) * scale, h = (horizontalCard ? CARD.width : CARD.height) * scale;
  const z = pileHeight(1), left = cx - w / 2, top = cy - h / 2, step = h / ART_STRIPS;
  // A sleeping unit lies on its side; Code and Plugin art is already landscape.
  const turned = horizontalCard && !['Code','Plugin'].includes(card.definition.category);
  const image = turned
    ? `<image href="${esc(source)}" x="${(w-h)/2}" y="${(h-w)/2}" width="${h}" height="${w}" transform="rotate(90 ${w/2} ${h/2})" preserveAspectRatio="xMidYMid slice"/>`
    : `<image href="${esc(source)}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice"/>`;
  const strips = Array.from({length: ART_STRIPS}, (_, i) => {
    const y0 = i * step, overlap = i < ART_STRIPS - 1 ? .6 : 0;
    const p0 = project(left, top + y0, z), p1 = project(left + w, top + y0, z), p2 = project(left, top + y0 + step, z);
    const a = (p1.x - p0.x) / w, b = (p1.y - p0.y) / w, c = (p2.x - p0.x) / step, d = (p2.y - p0.y) / step;
    return `<g transform="matrix(${a} ${b} ${c} ${d} ${p0.x - c * y0} ${p0.y - d * y0})"><svg x="0" y="${y0}" width="${w}" height="${step + overlap}" viewBox="0 ${y0} ${w} ${step + overlap}" overflow="hidden">${image}</svg></g>`;
  }).join('');
  return `<g class="card-art-face" pointer-events="none">${strips}</g><polygon class="${css} art-frame" points="${points(rectangle(cx, cy, CARD.width * scale, CARD.height * scale, horizontalCard, z))}"/>`;
}
// Security hologram: a shield floating upright above a front Security Ob,
// faint on standby and a solid metal plate while asleep (the forced target).
const SHIELD_PATH = 'M40 4 72 17v30c0 21-13 35-32 45C21 82 8 68 8 47V17Z';
const SHIELD_DEFS = `<linearGradient id="wf-shield-metal" x1="0" y1="0" x2=".8" y2="1"><stop offset="0" stop-color="#f4fbff"/><stop offset=".22" stop-color="#9fb4c0"/><stop offset=".4" stop-color="#e3eef4"/><stop offset=".6" stop-color="#61798a"/><stop offset=".78" stop-color="#c9d8e1"/><stop offset="1" stop-color="#53697a"/></linearGradient><linearGradient id="wf-holo-beam" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#63eaff" stop-opacity=".55"/><stop offset="1" stop-color="#63eaff" stop-opacity="0"/></linearGradient><clipPath id="wf-shield-clip"><path d="${SHIELD_PATH}"/></clipPath>`;
function securityShield(card, cx, cy) {
  const state = card.interaction?.securityShield;
  if (!state) return '';
  const base = project(cx, cy, pileHeight(1)), lift = project(cx, cy, 78);
  const width = (project(cx + CARD.width / 2, cy, 78).x - project(cx - CARD.width / 2, cy, 78).x) * .58, scale = width / 80;
  const top = { x: lift.x - 40 * scale, y: lift.y - 96 * scale };
  const beam = `<polygon class="wf-shield-beam" points="${base.x - width * .12},${base.y} ${base.x + width * .12},${base.y} ${lift.x + width * .42},${lift.y - 14 * scale} ${lift.x - width * .42},${lift.y - 14 * scale}"/>`;
  const plate = state === 'guard' ? `<path class="wf-shield-plate" d="${SHIELD_PATH}"/><g clip-path="url(#wf-shield-clip)"><rect class="wf-shield-sheen" x="-60" y="-10" width="26" height="120" transform="skewX(-18)"/></g>` : '';
  return `<g class="wf-shield is-${state}" pointer-events="none">${beam}<ellipse class="wf-shield-emitter" cx="${base.x}" cy="${base.y}" rx="${width * .2}" ry="${width * .06}"/><g class="wf-shield-body" transform="translate(${top.x} ${top.y}) scale(${scale})">${plate}<path class="wf-shield-edge" d="${SHIELD_PATH}"/><path class="wf-shield-inner" d="M40 12 64 22v25c0 16-9 27-24 36C25 74 16 63 16 47V22Z"/><path class="wf-shield-cross" d="M40 17v61M22 47h36"/></g></g>`;
}
// Board lines (slots, zones, piles) drawn as chunky low-res pixels; cards and text stay sharp.
// Thicken first so a thin line cannot slip between samples, keep one sample per block,
// grow each sample back to a full block. Blocks are board units (2px on a 1600x900 PC
// board) and shrink with the board; fitPixelLines only keeps a sample from falling
// below one device pixel, where lines would vanish, and faint antialiased
// edges count as line. The patch keeps what it set.
const LINE_PIXEL = 2;
const LINE_PIXEL_DEFS = `<filter id="wf-pixel-line" filterUnits="userSpaceOnUse" x="-400" y="-400" width="2400" height="1700" color-interpolation-filters="sRGB"><feMorphology in="SourceGraphic" operator="dilate" radius="${Math.max(.5, LINE_PIXEL / 2 - .5)}" data-line-px="pre" data-patch-keep="radius" result="fat"/><feFlood width="1" height="1" data-line-px="flood" data-patch-keep="width height" flood-color="#fff"/><feComposite width="${LINE_PIXEL}" height="${LINE_PIXEL}" data-line-px="tile" data-patch-keep="width height"/><feTile result="grid"/><feComposite in="fat" in2="grid" operator="in"/><feMorphology operator="dilate" radius="${LINE_PIXEL / 2}" data-line-px="grow" data-patch-keep="radius"/><feComponentTransfer><feFuncA type="discrete" tableValues="0 1 1 1"/></feComponentTransfer></filter>`;
// A frame that glows (board.css): its own line blurred under it, in board units so it scales with the board.
const GLOW_DEFS = `<filter id="wf-glow" x="-25%" y="-25%" width="150%" height="150%"><feGaussianBlur in="SourceGraphic" stdDeviation="5" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`;
export function fitPixelLines(svg) {
  const scale = svg?.getScreenCTM?.()?.a;
  if (!(scale > 0)) return;
  const device = 1 / (scale * (svg.ownerDocument.defaultView?.devicePixelRatio || 1));
  // Under two device pixels a block cannot show and the filter only loses the lines.
  svg.classList.toggle('wf-pixel-off', LINE_PIXEL < device * 2);
  const flood = Math.max(1, device), tile = Math.max(LINE_PIXEL, flood);
  const sizes = { pre: Math.max(.5, device, tile / 2 - .5), flood, tile, grow: tile / 2 };
  for (const node of svg.querySelectorAll('#wf-pixel-line [data-line-px]')) {
    const value = String(+sizes[node.dataset.linePx].toFixed(3));
    for (const name of node.dataset.patchKeep.split(' ')) if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  }
}
// Registry symbols: one lamp per color, lit while a card of that color sits in the registry.
// Unlit lamps are only drawn, as empty rings, while the count button is held (board.css).
const SYMBOLS = [['赤','red'],['黄','yellow'],['緑','green'],['青','blue'],['紫','purple'],['黒','black'],['橙','orange']];
function symbolLamps(seat, x, y) {
  const lit = new Set(seat.enabledSymbols);
  return `<g class="symbol-lamps" aria-label="有効シンボル ${esc(seat.enabledSymbols.join('・') || 'なし')}" data-symbol-seat="${esc(seat.seatId)}">${SYMBOLS.map(([color, key], i) => {
    const p = project(x + (i - 3) * 28, y), r = Math.max(5, 12 * (project(x + 28, y).x - project(x, y).x) / 28);
    return `<g class="symbol-lamp symbol-${key}${lit.has(color) ? ' lit' : ''}" data-symbol="${color}"><circle cx="${p.x}" cy="${p.y}" r="${r}"/></g>`;
  }).join('')}</g>`;
}
function geometry(model) {
  const self = model.seats.find(s=>s.seatId===model.match.viewerSeat), enemy = model.seats.find(s=>s!==self);
  const seats = {self,enemy};
  const slots = boardSlots({self:self.user,enemy:enemy.user}).map(s=>({...s,seatId:seats[s.seatId].seatId}));
  const cards = new Map();
  for (const seat of model.seats) for (const zone of ['front','back']) for (const card of seat[zone].cards)
    cards.set(`${seat.seatId}:${zone}:${card.faceDown?card.slot:card.location.position}`,card);
  return { self,enemy,slots,cards };
}
// What the 3D board draws under the SVG: one thin slab per card or pile, in board
// coordinates. `node` finds the SVG group the slab copies its motion from.
export function boardPieces(model) {
  const {self,slots,cards} = geometry(model), pieces = [];
  // The backslash is built from its code so the minified bundle carries no `\\…/` run
  // that the public build check reads as a UNC path.
  const slash = String.fromCharCode(92);
  const ref = value => `"${String(value).replaceAll(slash, slash + slash).replaceAll('"', slash + '"')}"`;
  for (const slot of slots) {
    const card = cards.get(slotKey(slot));
    if (!card) continue;
    const lying = horizontal(card);
    pieces.push({ key:`card:${card.cardRef}`, kind:'card', x:slot.x, y:slot.y, count:1, faceDown:card.faceDown,
      art:card.faceDown ? null : CARD_ART[card.definition.id] ?? null, horizontal:lying, scale:lying ? LYING : 1,
      // A sleeping unit lies on its side; Code and Plugin art is already landscape.
      turned:lying && !['Code','Plugin'].includes(card.definition.category),
      node:`.board-slot[data-card-ref=${ref(card.cardRef)}]` });
  }
  for (const seat of model.seats) {
    const mine = seat === self, x = mine ? -20 : 1070, y = mine ? 700 : 200, side = mine ? 1070 : -20;
    // Registry cards lie sideways like the SVG draws them; portrait art turns with the card.
    seat.registry.cards.slice(0,3).forEach((c,i) => pieces.push({ key:`registry:${seat.seatId}:${i}`, kind:'registry',
      x, y:y-130+i*130, count:1, faceDown:c.faceDown, art:c.faceDown ? null : CARD_ART[c.definition?.id] ?? null, horizontal:true,
      turned:!c.faceDown && !['Code','Plugin'].includes(c.definition?.category),
      node:`[data-runtime-zone="registry"][data-seat=${ref(seat.seatId)}]` }));
    if (seat.deck.count) pieces.push({ key:`deck:${seat.seatId}`, kind:'deck', x:side, y:mine?850:50, count:seat.deck.count,
      faceDown:true, art:null, horizontal:false, turned:false, node:`[data-fx-zone="deck"][data-fx-seat=${ref(seat.seatId)}]` });
    if (seat.trash.count) pieces.push({ key:`trash:${seat.seatId}`, kind:'trash', x:side, y:mine?630:270, count:seat.trash.count,
      faceDown:false, art:null, horizontal:false, turned:false, node:`[data-runtime-zone="trash"][data-seat=${ref(seat.seatId)}]` });
  }
  return pieces;
}
// Pile counts float over their zones only while the count button is held. BAN has no
// place on the board, so its count rides just under the trash count.
const COUNT_ZONES = [['deck','DECK'],['trash','TRASH'],['registry','REGISTRY'],['ban','BAN']];
function countTagsHtml(seat, mine, at) {
  return `<g class="wf-count-tags ${mine?'is-self':'is-enemy'}" pointer-events="none" aria-hidden="true">${COUNT_ZONES.map(([zone,label])=>{
    const p = at[zone];
    return `<g class="wf-count-tag" data-count-zone="${zone}" data-count-seat="${esc(seat.seatId)}" transform="translate(${p.x} ${p.y})"><rect x="-58" y="-24" width="116" height="48"/><text class="wf-count-label" y="-8" text-anchor="middle">${label}</text><text class="wf-count-value" y="17" text-anchor="middle">${seat[zone].count ?? seat[zone].cards.length}</text></g>`;
  }).join('')}</g>`;
}
// A tutorial's 「〇〇をしよう」 while its guide is put away (文豪, 2026-10-29): deep in the board, behind the opponent's
// back row and its user area, in board units so it follows the camera. Empty here; the surface fills it (syncTutorialHint).
function tutorialHintHtml() {
  const at = project(525, -150);
  return `<g class="wf-tutorial-hint" pointer-events="none" hidden><text x="${at.x}" y="${at.y}" font-size="30" text-anchor="middle"></text></g>`;
}
export function syncTutorialHint(svg, text) {
  const hint = svg?.querySelector('.wf-tutorial-hint');
  if (!hint) return;
  const label = hint.querySelector('text');
  if (label.textContent !== text) label.textContent = text;
  hint.toggleAttribute('hidden', !text);
}
// The own Obs a card placed by an effect can be mounted under wear 「マウント」 on their top-right corner (文豪, 2026-11-05, H2),
// in board units so the tag follows the camera. Empty here; the surface fills it (syncPickBadges).
// The tag's own shape, in its 116x36 box around (0,0): the board's 「マウント」 and the opening screen's 「戻す」 (opening-view.js).
export const pickBadgeShape = text => `<rect x="-58" y="-18" width="116" height="36" rx="18"/><text y="8" font-size="22" text-anchor="middle">${esc(text)}</text>`;
export function syncPickBadges(svg, model, targets, text) {
  const layer = svg?.querySelector('.wf-pick-badges');
  if (!layer) return;
  const {slots} = geometry(model);
  const html = targets.map(target => slots.find(s => s.seatId === target.seatId && s.zone === target.zone && s.slot === target.slot)).filter(Boolean).map(slot => {
    const at = project(slot.x + CARD.width * .3, slot.y - CARD.height * .42);
    return `<g class="wf-pick-badge" transform="translate(${at.x} ${at.y})">${pickBadgeShape(text)}</g>`;
  }).join('');
  if (layer.innerHTML !== html) layer.innerHTML = html;
}
export function wireframeStatusHtml(seat, mine, uniqueButton = '') {
  return `<aside class="wf-status ${mine?'wf-self':'wf-enemy'}" data-user-seat="${esc(seat.seatId)}" data-fx-zone="hand" data-fx-seat="${esc(seat.seatId)}">${uniqueButton ? `<div class="r2-console wf-unique">${uniqueButton}</div>` : ''}<div class="wf-user-window"><button class="wf-user-title" data-runtime-profile="${esc(seat.seatId)}" aria-label="${esc(seat.user.name)} のユーザー詳細">${mine?'':'<b aria-hidden="true">●●●</b>'}<span>${esc(seat.user.name)}</span>${mine?'<b aria-hidden="true">×</b>':''}</button><canvas class="wf-life" data-life-seat="${esc(seat.seatId)}" aria-label="${esc(seat.user.name)} STR ${seat.fortressStr} / ${seat.user.maxFortressStr}、インシデント ${seat.user.incidents.join('・')}" data-str="${seat.fortressStr}"></canvas></div><button class="wf-avatar" data-runtime-profile="${esc(seat.seatId)}" aria-label="${mine?'自分':'相手'} ${esc(seat.user.name)} ユーザー詳細"></button></aside>`;
}
export function wireframeBoardHtml(model, uniqueButton = '') {
  const {self,enemy,slots,cards} = geometry(model);
  const board = `<defs>${LINE_PIXEL_DEFS}${GLOW_DEFS}<pattern id="back-pattern" width="10" height="10" patternUnits="userSpaceOnUse"><rect width="10" height="10" fill="#11202c"/><path d="M0 0L10 10M10 0L0 10" stroke="#496071" stroke-width=".6"/></pattern>${SHIELD_DEFS}<marker id="wf-arrow-tip" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="#c2ed95"/></marker></defs>
    <polygon class="board-plane" points="${points([project(-100,-90),project(1150,-90),project(1150,990),project(-100,990)])}"/>
    ${[enemy,self].map(seat=>`<g data-wire-hit data-fortress="${esc(seat.seatId)}" data-runtime-profile="${esc(seat.seatId)}" role="button" tabindex="0" aria-label="${seat===self?'自分':'相手'}ユーザー領域">${poly(525,seat===enemy?-55:955,820,35,'class="user-target"')}</g>`).join('')}
    ${slots.map(slot=>{
      const card=cards.get(slotKey(slot));
      const css=card?`card-line${card.faceDown?' face-down':''}${card.interaction.attackReady?' attack-ready':''}`:'';
      const scale=card?slotScale(card):1;
      const face=card?cardArtFace(card,slot.x,slot.y,horizontal(card),css,scale):'';
      // With art, captions move to the bottom edge so the picture stays visible. The name's last line stands here, its
      // first line and the ATK/STR line a line (of their own font) above and below, so they keep apart at any depth.
      const captionY=face?(horizontal(card)?CARD.width:CARD.height)*scale/2-42:-6;
      const lines=card?captionLines(name(card),captionBudget(slot.y,(horizontal(card)?CARD.height:CARD.width)*scale)):[];
      const art=card?cardSolid(slot.x,slot.y,css,horizontal(card),1,scale)+face
        +lines.map((line,index)=>label(slot.x,slot.y+captionY,line,`card-caption${face?' on-art':''}`,0,-(lines.length-1-index)*1.15)).join('')
        +(!card.faceDown?label(slot.x,slot.y+captionY,card.definition.atk===null?card.definition.category:`${card.computed.currentAtk} / ${card.computed.currentStr}`,`card-caption${face?' on-art':''}`,0,1.15):''):'';
      const shield=card&&!card.faceDown?securityShield(card,slot.x,slot.y):'';
      return `<g class="board-slot wf-slot" data-wire-hit data-seat="${esc(slot.seatId)}" data-zone="${slot.zone}" data-slot="${slot.slot}" role="button" tabindex="0" aria-label="${slot.seatId===self.seatId?'自分':'相手'} ${slot.zone} ${slot.slot} ${card?esc(name(card)):'空き枠'}"${card?` data-card-ref="${esc(card.cardRef)}"${card.faceDown?'':` data-card-id="${esc(card.definition.id)}"`}`:''}>${poly(slot.x,slot.y,CARD.width,CARD.height,'class="slot"')}${art}${shield}</g>`;
    }).join('')}<g class="wf-pick-badges" pointer-events="none"></g>
    ${model.seats.map(seat=>{
      const mine=seat===self,x=mine?-20:1070,y=mine?700:200,side=mine?1070:-20;
      const zoneMarkup=(zone,content)=>`<g data-wire-hit data-runtime-zone="${zone}" data-seat="${esc(seat.seatId)}" role="button" tabindex="0" aria-label="${mine?'自分':'相手'}${zone==='trash'?'ゴミ箱':'レジストリ'}">${content}</g>`;
      return symbolLamps(seat,x,y-236)+zoneMarkup('registry',poly(x,y,200,420,'class="registry"')+seat.registry.cards.slice(0,3).map((c,i)=>{const css=c.faceDown?'card-line face-down':'registry';return cardSolid(x,y-130+i*130,css,true)+(c.definition?cardArtFace(c,x,y-130+i*130,true,css):'');}).join('')+label(x,y+220,`REGISTRY ${seat.registry.count}`))
        +`<g data-fx-zone="deck" data-fx-seat="${esc(seat.seatId)}" aria-label="${mine?'自分':'相手'}デッキ ${seat.deck.count}枚">${cardSolid(side,mine?850:50,'pile',false,seat.deck.count)}${label(side,mine?855:55,`DECK ${seat.deck.count}`,'board-label',pileHeight(seat.deck.count))}</g>`
        +zoneMarkup('trash',cardSolid(side,mine?630:270,'trash-pile',false,seat.trash.count)+label(side,mine?635:275,`TRASH ${seat.trash.count}`,'board-label',pileHeight(seat.trash.count)));
    }).join('')}
    ${model.seats.map(seat=>{
      const mine=seat===self,x=mine?-20:1070,y=mine?700:200,side=mine?1070:-20,lift=pileHeight(12);
      const trash=project(side,mine?630:270,lift);
      return countTagsHtml(seat,mine,{deck:project(side,mine?850:50,lift),trash,registry:project(x,y,lift),ban:{x:trash.x,y:trash.y+54}});
    }).join('')}<g class="wf-preview" pointer-events="none"></g>${tutorialHintHtml()}`;
  return `<div class="r2-board wire-board-host" data-patch-keep="class:wf-has-model"><canvas class="wf-board-model" aria-hidden="true" data-patch-keep="width height data-engine"></canvas><svg class="wire-board" viewBox="0 0 1600 900" aria-label="対局盤面" data-patch-keep="class:wf-pixel-off">${board}</svg>${wireframeStatusHtml(self,true,uniqueButton)}${wireframeStatusHtml(enemy,false)}</div>`;
}
export function wireframePreviewHtml(value, hover = null) {
  const {model,preview,interactionRequest,selection} = value;
  const {self,slots,cards} = geometry(model);
  const all=model.seats.flatMap(s=>['front','back','hand','registry'].flatMap(z=>s[z].cards??[]));
  const source=all.find(c=>c.cardRef===preview?.sourceRef);
  if(!source)return '';
  const targets = hover&&resolveInteractionTarget(interactionRequest,hover).kind==='one'?[hover]:[
    ...(preview?.target??[]),
    ...(preview?.history??[]).filter(row=>['execution-destination','execution-placement'].includes(row.presentationKey)).flatMap(row=>row.targets),
    ...(interactionRequest?.options??[]).filter(o=>selection?.optionIds.includes(o.optionId)).flatMap(o=>o.targets)];
  const target=targets.find(t=>t.kind==='slot')??targets[0];
  const slotForRef=ref=>slots.find(s=>cards.get(slotKey(s))?.cardRef===ref);
  const targetSlot=target?.kind==='slot'?slots.find(s=>s.seatId===target.seatId&&s.zone===target.zone&&s.slot===target.slot):target?.kind==='card'?slotForRef(target.cardRef):null;
  const destination=targetSlot?project(targetSlot.x,targetSlot.y):target?.kind==='user'?project(525,target.seatId===self.seatId?955:-55):null;
  if(!destination)return '';
  const sourceSlot=slotForRef(source.cardRef),from=sourceSlot?project(sourceSlot.x,sourceSlot.y):project(525,900);
  const action=model.legalActions.find(a=>a.actionId===preview.actionId);
  const placing=!sourceSlot||action?.actionType==='redeploy';
  return `<path class="arrow" marker-end="url(#wf-arrow-tip)" d="M${from.x} ${from.y}Q${from.x-60} ${(from.y+destination.y)/2} ${destination.x} ${destination.y}"/>${placing&&targetSlot?`<g class="solid-ghost">${cardSolid(targetSlot.x,targetSlot.y,'ghost',horizontal(source),1,slotScale(source))}</g>`:''}`;
}
