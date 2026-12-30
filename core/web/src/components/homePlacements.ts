import type { BentoCardPlacement, CardSize } from '../../../schema/layout.js';
import type { ResolvedPack } from '../../../schema/workbench.js';

export function defaultHomeCards(pack: ResolvedPack) {
  const featured = pack.cards.filter(card => card.homeFeatured);
  return featured.length || pack.manifest.category === 'core' ? featured : pack.cards.slice(0, 1);
}

// The grid stops using implicit defaults once a pack has any saved placement.
// Materialize its other featured cards on the first edit so they stay on the desk.
export function packPlacements(pack: ResolvedPack, placements: BentoCardPlacement[]) {
  const packId = pack.manifest.id;
  const saved = placements.filter(item => item.packId === packId);
  if (saved.length) return saved;
  const start = nextOrder(placements);
  return defaultHomeCards(pack).map((card, i) => ({
    packId, cardId: card.id, size: card.defaultSize, order: start + i, hidden: false
  }));
}

function nextOrder(placements: BentoCardPlacement[]) {
  return placements.reduce((order, item) => Math.max(order, item.order + 1), 0);
}

export function setHomeChoice(
  placements: BentoCardPlacement[],
  pack: ResolvedPack,
  cardId: string,
  choice: CardSize | 'hidden'
): BentoCardPlacement[] {
  const packId = pack.manifest.id;
  const next = [...placements];
  if (!next.some(item => item.packId === packId)) next.push(...packPlacements(pack, next));
  const index = next.findIndex(item => item.packId === packId && item.cardId === cardId);
  if (index < 0) {
    if (choice !== 'hidden') next.push({ packId, cardId, size: choice, hidden: false, order: nextOrder(next) });
  } else {
    const item = next[index];
    next[index] = choice === 'hidden' ? { ...item, hidden: true } : { ...item, size: choice, hidden: false };
  }
  return next;
}
