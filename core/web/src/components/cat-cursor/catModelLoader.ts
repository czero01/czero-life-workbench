import type { createCatModel } from './catModel.js';

type Model = NonNullable<ReturnType<typeof createCatModel>>;

// The overlay, the preview and all portraits share one small WebGL surface.
// Each consumer copies its frame before another pose is drawn.
let active: Model | null | undefined;
let users = 0;

export function acquireCatModel(ready: (model: Model) => void): () => void {
  let released = false;
  users++;
  void import('./catModel.js')
    .then(({ createCatModel }) => {
      if (released) return;
      if (active === undefined) {
        active = null;
        active = createCatModel();
      }
      if (active) ready(active);
    })
    .catch(() => {
      // A failed chunk or unavailable GPU leaves the Canvas2D renderer in charge.
    });
  return () => {
    if (released) return;
    released = true;
    if (--users === 0) {
      active?.dispose();
      active = undefined;
    }
  };
}
