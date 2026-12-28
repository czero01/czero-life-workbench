import { useSyncExternalStore } from 'react';

// Keep the board and forms mounted when rotating a phone or resizing a window.
function mediaQuery(query: string) {
  function matches() {
    return globalThis.matchMedia?.(query).matches ?? false;
  }

  function subscribe(update: () => void) {
    const media = globalThis.matchMedia?.(query);
    media?.addEventListener('change', update);
    return () => media?.removeEventListener('change', update);
  }

  return () => useSyncExternalStore(subscribe, matches, () => false);
}

export const useMobileLayout = mediaQuery('(max-width: 720px)');
export const useNarrowDesktop = mediaQuery('(max-width: 1099px)');
