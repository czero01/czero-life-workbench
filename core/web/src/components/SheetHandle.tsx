import React, { useRef } from 'react';

// Only the handle owns vertical dragging. Lists, text selection and inputs keep
// their native gestures in the rest of the sheet.
export function SheetHandle({ onClose }: { onClose: () => void }) {
  const drag = useRef<{ id: number; y: number; start: number } | null>(null);

  function finish(event: React.PointerEvent<HTMLDivElement>, cancel: boolean) {
    const start = drag.current;
    if (start?.id !== event.pointerId) return;
    drag.current = null;
    const sheet = event.currentTarget.parentElement!;
    const distance = Math.max(0, event.clientY - start.y);
    const velocity = distance / Math.max(1, event.timeStamp - start.start);
    const close =
      !cancel &&
      (distance > Math.min(130, sheet.clientHeight * 0.23) || (distance > 32 && velocity > 0.55));
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    sheet.style.removeProperty('translate');
    if (reduce || !sheet.animate || distance < 1) {
      if (close) onClose();
      return;
    }
    const movement = sheet.animate(
      [{ translate: '0 ' + distance + 'px' }, { translate: close ? '0 105%' : '0 0' }],
      { duration: close ? 175 : 310, easing: close ? 'ease-in' : 'cubic-bezier(.17,.9,.2,1.1)' }
    );
    if (close)
      movement.onfinish = () => {
        if (sheet.isConnected) onClose();
      };
  }

  return (
    <div
      className="sheet-handle"
      aria-hidden="true"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, y: event.clientY, start: event.timeStamp };
      }}
      onPointerMove={(event) => {
        if (drag.current?.id !== event.pointerId) return;
        const offset = Math.max(0, event.clientY - drag.current.y);
        event.currentTarget.parentElement!.style.translate = '0 ' + offset + 'px';
      }}
      onPointerUp={(event) => finish(event, false)}
      onPointerCancel={(event) => finish(event, true)}
      onLostPointerCapture={(event) => finish(event, true)}
    />
  );
}
