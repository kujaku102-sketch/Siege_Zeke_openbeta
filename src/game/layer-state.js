export function normalizeLayerState(card) {
  if (!card || typeof card !== "object") return card;
  card.temporaryLayer = card.temporaryLayer === true;
  if (Array.isArray(card.mounted)) {
    card.mounted = card.mounted.map((mounted) => normalizeLayerState(mounted));
  } else {
    card.mounted = [];
  }
  return card;
}

// Rulebook 3.4: a Code put under an Ob by ordinary execution or placement (layerRole "mount" / "code") is one per Ob. A Code that came in as a layered
// material (layerRole "layered") is not counted: the layered execution takes the whole stack of its materials as it is (6.3).
export function hasNormalMountCode(host) {
  return (host?.mounted ?? []).some((layer) => layer?.category === "Code" && layer.layerRole !== "layered");
}
