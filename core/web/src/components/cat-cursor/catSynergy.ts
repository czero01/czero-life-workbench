export type CatSynergyEvent =
  | { type: 'todo-completed'; label?: string }
  | { type: 'jarvis-reply'; label?: string }
  | { type: 'pet-now' }
  | { type: 'drop-treat'; x?: number; y?: number }
  | { type: 'test-meow'; text?: string }
  | { type: 'coat-changed'; coatName: string };

type CatSynergyListener = (event: CatSynergyEvent) => void;

const listeners = new Set<CatSynergyListener>();

export function emitCatSynergy(event: CatSynergyEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Never let decorative cat reactions interfere with core workbench actions
    }
  }
}

export function subscribeCatSynergy(listener: CatSynergyListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
