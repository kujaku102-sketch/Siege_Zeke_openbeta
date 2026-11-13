import { TRACE_TAGS, trace, TRACE, tracing, waypoint } from "../engine-trace.js";
import { nextRng } from "../runtime/rng.js";
import { RuntimeError } from "../runtime/factory.js";
import { CARD_LIBRARY } from "../../data/cards.js";
import { isObCard } from "../card-types.js";

export const otherPlayer = (id) => id === "player" ? "ai" : "player";

export const exactKeys = (value, keys) => isPlainObject(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

export const isPlainObject = (value) => value !== null && typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

export const isNonEmptyString = (value) => typeof value === "string" && value.length > 0;

export const isCounter = (value) => Number.isSafeInteger(value) && value >= 0;

export const classKey = (value) => String(value ?? "").replaceAll("・", "").trim();

export const isElectronFairy = (card) => {
  const values = card.classes ?? card.cardClass ?? [];
  return (Array.isArray(values) ? values : String(values).split(/[\/／]/)).some((value) => classKey(value) === "エレクトロンフェアリー");
};

export const isSlashSpell = (card) => card.category === "Sp" && card.name.startsWith("/") && card.name.endsWith("/*");

export function shuffle(items, rng = Math.random) {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(rng() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

export function runtimeRng(context) {
  return () => {
    const result = nextRng(context.rngState);
    if (!result.ok) throw new RuntimeError(result.error.code);
    context.rngState = result.value.state;
    return result.value.value;
  };
}

const logCardNames = Object.values(CARD_LIBRARY).filter((card) => card?.name).sort((a, b) => b.name.length - a.name.length);

// The card a log line is about: the first card (longest name first) whose name the line begins with, followed by one of the separators, or follows
// `誘発: ` at the line's start, or is the one the line puts in 「」 before a verb of executing. Found from the line's own prefixes in the table of names,
// not by trying every name of the library on every line.
const LOG_NAME_SEPARATORS = new Set([":", "：", "が", "を"]);
const LOG_TRIGGER_PREFIX = "誘発: ";
const logCardByName = new Map();
logCardNames.forEach((card, rank) => { if (!logCardByName.has(card.name)) logCardByName.set(card.name, { card, rank }); });
function findLogCard(text, quoted) {
  let best = null;
  const consider = (name) => { const found = logCardByName.get(name); if (found && (best === null || found.rank < best.rank)) best = found; };
  for (let at = 1; at < text.length; at += 1) if (LOG_NAME_SEPARATORS.has(text[at])) consider(text.slice(0, at));
  if (text.startsWith(LOG_TRIGGER_PREFIX)) for (let end = LOG_TRIGGER_PREFIX.length + 1; end <= text.length; end += 1) consider(text.slice(LOG_TRIGGER_PREFIX.length, end));
  if (quoted !== undefined) consider(quoted);
  return best?.card;
}

function logSource(state, text, tone) {
  const quoted = text.match(/「([^」]+)」を.{0,16}(?:実行|インストール|配置|起動)/)?.[1];
  const source = findLogCard(text, quoted);
  if (!source) return { cardId: null, actor: ["action", "turn"].includes(tone) ? state.active : null };
  const ownersIn = (zones) => Object.entries(state.players ?? {}).filter(([, player]) =>
    zones.some((zone) => player[zone]?.some((card) => card.name === source.name))).map(([playerId]) => playerId);
  const publicOwners = ownersIn(["front", "back", "registry"]);
  const owners = publicOwners.length ? publicOwners : ownersIn(["hand", "trash"]);
  return { cardId: source.id, actor: owners.length === 1 ? owners[0] : tone === "action" ? state.active : null };
}

// Log ids count up from the newest entry's id, so they depend only on the log itself (no clock, no extra state key).
function nextLogId(log) {
  const last = String(log.at(-1)?.id ?? "");
  const serial = /^L(\d+)$/.exec(last);
  return `L${serial ? Number(serial[1]) + 1 : log.length + 1}`;
}

export function addLog(state, text, tone = "info", details = {}) {
  const source = logSource(state, text, tone);
  state.log.push({ id: nextLogId(state.log), text, tone, turn: state.turnNumber, ...source, ...details });
  if (state.log.length > 120) state.log.shift();
}

export function cardsInPlay(state) {
  const entries = [];
  for (const [playerId, player] of Object.entries(state.players)) {
    for (const zoneName of ["front", "back"]) for (const card of player[zoneName]) entries.push({ playerId, zoneName, card });
  }
  return entries;
}

export function hasClass(card, className) {
  const expected = classKey(className);
  return (card.classes ?? []).some((value) => classKey(value) === expected);
}

export function cardTraits(card) {
  const traits = [...new Set(Array.isArray(card.traits) ? card.traits : [])];
  if (isObCard(card) && (String(card.sourceSheet ?? "").includes("インセクト") || hasClass(card, "インセクト")) && !traits.includes("インセクト")) traits.push("インセクト");
  return traits;
}

export function sourceCardByName(state, playerId, sourceName) {
  const player = state.players[playerId];
  return [...player.front, ...player.back, ...player.hand, ...player.trash, ...player.registry]
    .find((card) => card.name === sourceName)
    ?? Object.values(CARD_LIBRARY).find((card) => card.name === sourceName);
}

export function activeCards(state, playerId, cardId) {
  const player = state.players[playerId];
  return [...player.front, ...player.back].filter((card) => card.id === cardId);
}

// 「効果テキストを持たない」: 本文が空・(効果なし)のカードに加えて、キーワード([セキュリティ]・[プロテクト:1]など)だけのカードも入る
// (キーワードは表記上コンポーネントで、効果テキストではない。文豪の裁定 2026-11-12)
export function hasNoEffectText(card) {
  const text = String(card?.text ?? "").replace(/[\[［][^\]］]*[\]］]/g, "").trim();
  return /^(?:|\(効果なし\)|（効果なし）)$/.test(text);
}

export function isArmsBandCard(card) {
  const number = Number(String(card?.id ?? "").match(/^SZTB-(\d{3})$/)?.[1]);
  return card?.name?.includes("アームズバンド") || (number >= 90 && number <= 102);
}

export function isArmsBandOb(card) {
  return isArmsBandCard(card) && isObCard(card);
}

export function findCard(state, uid) {
  for (const [playerId, player] of Object.entries(state.players)) {
    for (const zoneName of ["hand", "front", "back", "registry", "trash", "deck"]) {
      const card = player[zoneName].find((item) => item.uid === uid);
      if (card) return { playerId, zoneName, card };
    }
  }
  return null;
}

export function provisional(state, text, card = null) {
  const key = `${card?.id ?? "RULE"}:${text}`;
  if (!state.provisional.some((item) => item.key === key)) state.provisional.push({ key, text, cardId: card?.id ?? null });
  addLog(state, `暫定処理: ${text}`, "warning");
}

// 勝敗固定後は新しいプレイ・発動宣言を受け付けない(宣言済み効果の解決だけが続く)。
const RESULT_LOCKED_MESSAGE = "勝敗が固定されたため新しい行動はできない。";

function resultLocked(state) {
  return Boolean(state.winner || state.victory?.lockedOutcome);
}

// 開始前のマリガン確認(state.opening)が終わるまで、通常の行動はできない。
const OPENING_BLOCKED_MESSAGE = "開始前の手札確認が終わるまで行動できない。";

export function newActionBlock(state) {
  return resultLocked(state) ? RESULT_LOCKED_MESSAGE : state.opening ? OPENING_BLOCKED_MESSAGE : null;
}

// The one place memory is paid (cost) or taken away by an effect (role "result"). Value for value the same as `player.memory -= amount`.
export function payMemory(state, playerId, amount, reason, { role = "cost" } = {}) {
  const player = state.players[playerId];
  const before = player.memory;
  player.memory -= amount;
  if (TRACE && tracing()) trace(state, { tag: role === "cost" ? TRACE_TAGS.COST : TRACE_TAGS.RESULT, op: "consume_memory", playerId, amount, reason, before, after: player.memory });
  if (TRACE && tracing() && role === "cost" && reason === "execution") waypoint(state, "rule:pay-execution-cost", true, { playerId });
}

export function fail(state, message, silent) {
  if (TRACE && tracing()) trace(state, { tag: TRACE_TAGS.CONDITION, result: false, reason: message, silent: Boolean(silent) });
  state.message = message;
  if (!silent) addLog(state, message, "warning");
  return false;
}
