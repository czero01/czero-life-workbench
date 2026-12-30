import { Check, EyeOff, LayoutDashboard } from 'lucide-react';
import React from 'react';
import type { BentoCardPlacement, CardSize } from '../../../schema/layout.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import { packPlacements } from './homePlacements.js';

const sizes = { '1x1': '标准', '2x1': '宽幅', '2x2': '大号', hidden: '不显示' } as const;
type Choice = CardSize | 'hidden';

export function homeSummary(pack: ResolvedPack, placements: BentoCardPlacement[]) {
  const visible = packPlacements(pack, placements).filter(item => !item.hidden);
  if (!visible.length) return '首页不显示';
  if (pack.cards.length > 1) return `首页显示 ${visible.length} 张卡片`;
  return `首页 · ${sizes[visible[0].size]} ${visible[0].size.replace('x', ' × ')}`;
}

export function HomeCardChoices({ pack, placements, busy, onChange }: {
  pack: ResolvedPack;
  placements: BentoCardPlacement[];
  busy: boolean;
  onChange: (cardId: string, choice: Choice) => void;
}) {
  const settings = packPlacements(pack, placements);
  return (
    <div className="pm-home">
      <h3><LayoutDashboard size={16} aria-hidden />首页卡片</h3>
      {pack.cards.map(card => {
        const item = settings.find(placement => placement.cardId === card.id);
        const selected = item && !item.hidden ? item.size : 'hidden';
        const name = `home:${pack.manifest.id}:${card.id}`;
        return (
          <fieldset key={card.id} aria-disabled={busy}>
            <legend className={pack.cards.length === 1 && card.title === (pack.customTitle || pack.manifest.name)
              ? 'cz-sr-only' : undefined}>{card.title}</legend>
            <div className="pm-choices">
              {Object.entries(sizes).map(([key, label]) => (
                <label className="pm-choice" key={key}>
                  <input type="radio" name={name} value={key} checked={selected === key}
                    onChange={() => { if (!busy) onChange(card.id, key as Choice); }} />
                  <span className="pm-preview" data-size={key} aria-hidden>
                    {key === 'hidden' ? <EyeOff size={23} strokeWidth={1.6} /> : <><i /><i /><i /><i /></>}
                  </span>
                  <span className="pm-caption">{label}
                    {key !== 'hidden' && <small>{key.replace('x', ' × ')}</small>}
                  </span>
                  {selected === key && <Check className="pm-check" size={16} strokeWidth={3} aria-hidden />}
                </label>
              ))}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}
