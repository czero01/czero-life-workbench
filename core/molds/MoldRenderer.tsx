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
import type { MoldActionContext, MoldMutationHandler } from './types.js';
import '../web/src/styles/mold-editors.css';

export interface MoldRendererProps {
  packId?: string;
  card: ResolvedCard;
  compact?: boolean;
  cardSize?: CardSize;
  onToggleItem?: MoldToggleHandler;
  onMutateCard?: MoldMutationHandler;
  actionContext?: MoldActionContext;
}

export const MoldRenderer: React.FC<MoldRendererProps> = ({
  packId,
  card,
  compact = false,
  cardSize,
  onToggleItem,
  onMutateCard,
  actionContext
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

  const effectivePackId =
    packId ?? (card as ResolvedCard & { packId?: string }).packId ?? '';

  switch (card.mold) {
    case 'checklist-card':
      return (
        <ChecklistCardMold
          packId={effectivePackId}
          cardId={card.id}
          data={card.data as ChecklistPayload}
          compact={compact}
          onToggleItem={onToggleItem}
          onMutateCard={onMutateCard}
          actionContext={actionContext}
        />
      );
    case 'heatmap-streak':
      return (
        <HeatmapStreakMold
          packId={effectivePackId}
          cardId={card.id}
          data={card.data as HeatmapStreakPayload}
          compact={compact}
          cardSize={cardSize}
          onMutateCard={onMutateCard}
        />
      );
    case 'progress-ring':
      return (
        <ProgressRingMold
          packId={effectivePackId}
          cardId={card.id}
          data={card.data as ProgressRingPayload}
          compact={compact}
          cardSize={cardSize}
          onMutateCard={onMutateCard}
        />
      );
    case 'recipe-steps':
      return (
        <RecipeStepsMold
          packId={effectivePackId}
          cardId={card.id}
          data={card.data as RecipeStepsPayload}
          compact={compact}
          onMutateCard={onMutateCard}
          actionContext={actionContext}
        />
      );
    case 'metric-trend':
      return (
        <MetricTrendMold
          packId={effectivePackId}
          cardId={card.id}
          data={card.data as MetricTrendPayload}
          compact={compact}
          cardSize={cardSize}
          onMutateCard={onMutateCard}
          actionContext={actionContext}
        />
      );
    case 'gallery-shelf':
      return (
        <GalleryShelfMold
          packId={effectivePackId}
          cardId={card.id}
          data={card.data as GalleryShelfPayload}
          compact={compact}
          onMutateCard={onMutateCard}
          actionContext={actionContext}
        />
      );
    case 'countdown-alert':
      return (
        <CountdownAlertMold
          packId={effectivePackId}
          cardId={card.id}
          data={card.data as CountdownAlertPayload}
          compact={compact}
          onMutateCard={onMutateCard}
        />
      );
    case 'markdown-note':
      return (
        <MarkdownNoteMold
          packId={effectivePackId}
          cardId={card.id}
          cardTitle={card.title}
          data={card.data as MarkdownNotePayload}
          compact={compact}
          onMutateCard={onMutateCard}
          actionContext={actionContext}
        />
      );
    default:
      return <div className="cz-empty-state">不支持的卡片模具类型</div>;
  }
};
