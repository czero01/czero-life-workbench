import React from 'react';
import type { CardSize } from '../schema/layout.js';
import type {
  ChecklistPayload,
  CountdownAlertPayload,
  GalleryShelfPayload,
  HeatmapStreakPayload,
  MarkdownNotePayload,
  MetricTrendPayload,
  ProgressRingPayload,
  RecipeStepsPayload
} from '../schema/molds.js';
import type { ResolvedCard } from '../schema/workbench.js';
import { ChecklistCardMold, type MoldToggleHandler } from './ChecklistCardMold.js';
import { CountdownAlertMold } from './CountdownAlertMold.js';
import { GalleryShelfMold } from './GalleryShelfMold.js';
import { HeatmapStreakMold } from './HeatmapStreakMold.js';
import { MarkdownNoteMold } from './MarkdownNoteMold.js';
import { MetricTrendMold } from './MetricTrendMold.js';
import { ProgressRingMold } from './ProgressRingMold.js';
import { RecipeStepsMold } from './RecipeStepsMold.js';

export interface MoldRendererProps {
  packId: string;
  card: ResolvedCard;
  compact?: boolean;
  cardSize?: CardSize;
  onToggleItem?: MoldToggleHandler;
}

export const MoldRenderer: React.FC<MoldRendererProps> = ({
  packId,
  card,
  compact = false,
  cardSize,
  onToggleItem
}) => {
  if (card.error) {
    return (
      <div className="cz-card-error" role="alert">
        <strong>数据校验异常：</strong>
        <span>{card.error}</span>
      </div>
    );
  }

  if (!card.data) {
    return <div className="cz-empty-state">暂无卡片数据</div>;
  }

  switch (card.mold) {
    case 'checklist-card':
      return (
        <ChecklistCardMold
          packId={packId}
          cardId={card.id}
          data={card.data as ChecklistPayload}
          compact={compact}
          onToggleItem={onToggleItem}
        />
      );
    case 'heatmap-streak':
      return (
        <HeatmapStreakMold
          data={card.data as HeatmapStreakPayload}
          compact={compact}
          cardSize={cardSize}
        />
      );
    case 'progress-ring':
      return (
        <ProgressRingMold
          data={card.data as ProgressRingPayload}
          compact={compact}
          cardSize={cardSize}
        />
      );
    case 'recipe-steps':
      return (
        <RecipeStepsMold
          data={card.data as RecipeStepsPayload}
          compact={compact}
        />
      );
    case 'metric-trend':
      return (
        <MetricTrendMold
          data={card.data as MetricTrendPayload}
          compact={compact}
          cardSize={cardSize}
        />
      );
    case 'gallery-shelf':
      return (
        <GalleryShelfMold
          data={card.data as GalleryShelfPayload}
          compact={compact}
        />
      );
    case 'countdown-alert':
      return (
        <CountdownAlertMold
          data={card.data as CountdownAlertPayload}
          compact={compact}
        />
      );
    case 'markdown-note':
      return (
        <MarkdownNoteMold
          data={card.data as MarkdownNotePayload}
          compact={compact}
        />
      );
    default:
      return <div className="cz-empty-state">不支持的卡片模具类型</div>;
  }
};
