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

// The compact drag label has a different footprint. Settle the real card in
// its grid cell without translating a full-size panel across its neighbours.
export function settleCard(card: HTMLElement) {
  if (!motionAllowed(card)) return;
  card.animate([
    { transform: 'scale(.98)', opacity: .75 },
    { transform: 'none', opacity: 1 }
  ], { duration: 190, easing: 'ease-out' });
}
