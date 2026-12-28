import { useSyncExternalStore } from 'react';

// Only the placement of live controls depends on the breakpoint. Keep the same
// board and form components mounted when a phone rotates or a window resizes.
const mobileQuery = '(max-width: 720px)';

function matches() {
  return globalThis.matchMedia?.(mobileQuery).matches ?? false;
}

function subscribe(update: () => void) {
  const mobile = globalThis.matchMedia?.(mobileQuery);
  mobile?.addEventListener('change', update);
  return () => mobile?.removeEventListener('change', update);
}

export function useMobileLayout() {
  return useSyncExternalStore(subscribe, matches, () => false);
}
