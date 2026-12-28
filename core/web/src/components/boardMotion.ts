function motionAllowed(element: HTMLElement): boolean {
  return typeof element.animate === 'function' &&
    !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

// Fly a miniature copy of the board character from the checked row to the new progress marker.
export function carryCheck(card: HTMLElement, target: EventTarget, progress: number) {
  if (!motionAllowed(card) || !(target instanceof Element)) return;
  const row = target.closest('[role=checkbox][aria-checked=false]');
  const start = row?.querySelector('.cz-checkbox-box')?.getBoundingClientRect();
  const track = card.querySelector('.cz-progress-track')?.getBoundingClientRect();
  const mark = card.querySelector('.bento-card-header .buddy');
  if (!start || !track || !mark) return;
  const box = card.getBoundingClientRect();
  const x = start.x - box.x, y = start.y - box.y;
  const dx = track.x + track.width * progress - start.x - 20;
  const dy = track.y - start.y - 6;
  const flight = document.createElement('span');
  flight.className = 'check-flight';
  flight.setAttribute('aria-hidden', 'true');
  flight.append(mark.cloneNode(true), '✓');
  flight.style.left = x + 'px';
  flight.style.top = y + 'px';
  card.append(flight);
  const animation = flight.animate([
    { transform: 'translate(-10px,0) rotate(8deg) scale(.4)', opacity: 0 },
    { transform: 'translate(0,-20px) rotate(-9deg) scale(.95)', opacity: 1, offset: .18 },
    { transform: `translate(${dx*.58}px,${dy-30}px) rotate(5deg) scale(1)`, opacity: 1, offset: .6 },
    { transform: `translate(${dx}px,${dy}px) rotate(-3deg) scale(.78)`, opacity: 1, offset: .86 },
    { transform: `translate(${dx}px,${dy}px) scale(.34)`, opacity: 0 }
  ], { duration: 670, easing: 'cubic-bezier(.2,.64,.44,1)' });
  animation.onfinish = animation.oncancel = () => flight.remove();
}

export function settleCard(card: HTMLElement, preview: HTMLElement) {
  if (!motionAllowed(card)) return;
  const from = preview.getBoundingClientRect();
  const to = card.getBoundingClientRect();
  const dx = from.x - to.x + (from.width - to.width) / 2;
  const dy = from.y - to.y + (from.height - to.height) / 2;
  card.animate([
    { transform: `translate(${dx}px,${dy}px) scale(1.02) rotate(-2deg)`, zIndex: 3 },
    { transform: 'translate(0,0) scale(.99) rotate(.25deg)', zIndex: 3, offset: .77 },
    { transform: 'none', zIndex: 3 }
  ], { duration: 360, easing: 'cubic-bezier(.2,.82,.28,1)' });
}
