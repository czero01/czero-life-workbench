import React from 'react';
import { PluginRenderBoundary, PluginRepairButton } from '../web/src/components/PluginRepair.js';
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
import type { CardTone, PackAestheticStyle, PackManifest } from '../schema/pack.js';
import type { ResolvedCard } from '../schema/workbench.js';
import { ChecklistCardMold, type MoldToggleHandler } from './ChecklistCardMold.js';
import { CountdownAlertMold } from './CountdownAlertMold.js';
import { GalleryShelfMold } from './GalleryShelfMold.js';
import { HeatmapStreakMold } from './HeatmapStreakMold.js';
import { LedgerCardMold } from './LedgerCardMold.js';
import { MarkdownNoteMold } from './MarkdownNoteMold.js';
import { MemoCardMold } from './MemoCardMold.js';
import { MetricTrendMold } from './MetricTrendMold.js';
import { ObsidianNotesCardMold } from './ObsidianNotesCardMold.js';
import { ProgressRingMold } from './ProgressRingMold.js';
import { RecipeStepsMold } from './RecipeStepsMold.js';
import {
  buildMoldSurfaceAttributes,
  type MoldActionContext,
  type MoldAestheticContext,
  type MoldMutationHandler
} from './types.js';
import '../web/src/styles/mold-editors.css';

export interface MoldRendererProps {
  packId?: string;
  packCategory?: PackManifest['category'];
  aestheticStyle?: PackAestheticStyle;
  cardTone?: CardTone;
  aestheticContext?: MoldAestheticContext;
  card: ResolvedCard;
  compact?: boolean;
  cardSize?: CardSize;
  onToggleItem?: MoldToggleHandler;
  onMutateCard?: MoldMutationHandler;
  actionContext?: MoldActionContext;
}

export const MoldRenderer: React.FC<MoldRendererProps> = props => (
  <PluginRenderBoundary key={`${props.packId}:${props.card.id}`} pluginId={props.packId} cards={[props.card]}>
    <MoldContent {...props} />
  </PluginRenderBoundary>
);

const MoldContent: React.FC<MoldRendererProps> = ({
  packId,
  packCategory,
  aestheticStyle,
  cardTone,
  aestheticContext,
  card,
  compact = false,
  cardSize,
  onToggleItem,
  onMutateCard,
  actionContext
}) => {
  const effectivePackId =
    packId ?? (card as ResolvedCard & { packId?: string }).packId ?? '';

  const effectiveAesthetic: MoldAestheticContext | undefined =
    aestheticContext || packCategory || aestheticStyle || cardTone
      ? {
          ...aestheticContext,
          ...(packCategory !== undefined ? { packCategory } : {}),
          ...(aestheticStyle !== undefined ? { aestheticStyle } : {}),
          ...(cardTone !== undefined ? { cardTone } : {})
        }
      : undefined;

  const surfaceAttrs = buildMoldSurfaceAttributes(effectiveAesthetic, effectivePackId);

  if (card.error) {
    return (
      <div className="cz-card-error" role="alert" {...surfaceAttrs}>
        <strong>数据校验异常：</strong>
        <span>{card.error}</span>
        {effectivePackId && <PluginRepairButton pluginId={effectivePackId} cards={[card]} />}
      </div>
    );
  }

  if (!card.data) {
    return (
      <div className="cz-empty-state" {...surfaceAttrs}>
        暂无卡片数据
      </div>
    );
  }

  switch (card.mold) {
    case 'checklist-card':
      return (
        <ChecklistCardMold
          packId={effectivePackId}
          cardId={card.id}
          cardTitle={card.title}
          data={card.data as ChecklistPayload}
          compact={compact}
          aestheticContext={effectiveAesthetic}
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
          cardTitle={card.title}
          data={card.data as HeatmapStreakPayload}
          compact={compact}
          cardSize={cardSize}
          aestheticContext={effectiveAesthetic}
          onMutateCard={onMutateCard}
        />
      );
    case 'progress-ring':
      return (
        <ProgressRingMold
          packId={effectivePackId}
          cardId={card.id}
          cardTitle={card.title}
          data={card.data as ProgressRingPayload}
          compact={compact}
          cardSize={cardSize}
          aestheticContext={effectiveAesthetic}
          onMutateCard={onMutateCard}
        />
      );
    case 'recipe-steps':
      return (
        <RecipeStepsMold
          packId={effectivePackId}
          cardId={card.id}
          cardTitle={card.title}
          data={card.data as RecipeStepsPayload}
          compact={compact}
          aestheticContext={effectiveAesthetic}
          onMutateCard={onMutateCard}
          actionContext={actionContext}
        />
      );
    case 'metric-trend':
      if (effectivePackId === 'core-ledger' || card.id === 'ledger-overview') {
        return (
          <LedgerCardMold
            packId={effectivePackId}
            cardId={card.id}
            compact={compact}
            cardSize={cardSize}
            aestheticContext={effectiveAesthetic}
            actionContext={actionContext}
          />
        );
      }
      return (
        <MetricTrendMold
          packId={effectivePackId}
          cardId={card.id}
          cardTitle={card.title}
          data={card.data as MetricTrendPayload}
          compact={compact}
          cardSize={cardSize}
          aestheticContext={effectiveAesthetic}
          onMutateCard={onMutateCard}
          actionContext={actionContext}
        />
      );
    case 'gallery-shelf':
      if (effectivePackId === 'core-memo' || card.id === 'memo-list') {
        return (
          <MemoCardMold
            packId={effectivePackId}
            cardId={card.id}
            data={card.data as GalleryShelfPayload}
            compact={compact}
            aestheticContext={effectiveAesthetic}
            onMutateCard={onMutateCard}
          />
        );
      }
      if (effectivePackId === 'core-obsidian' || card.id === 'recent-notes') {
        return (
          <ObsidianNotesCardMold
            packId={effectivePackId}
            cardId={card.id}
            data={card.data as GalleryShelfPayload}
            compact={compact}
            cardSize={cardSize}
            aestheticContext={effectiveAesthetic}
          />
        );
      }
      return (
        <GalleryShelfMold
          packId={effectivePackId}
          cardId={card.id}
          cardTitle={card.title}
          data={card.data as GalleryShelfPayload}
          compact={compact}
          aestheticContext={effectiveAesthetic}
          onMutateCard={onMutateCard}
          actionContext={actionContext}
        />
      );
    case 'countdown-alert':
      return (
        <CountdownAlertMold
          packId={effectivePackId}
          cardId={card.id}
          cardTitle={card.title}
          data={card.data as CountdownAlertPayload}
          compact={compact}
          aestheticContext={effectiveAesthetic}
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
          aestheticContext={effectiveAesthetic}
          onMutateCard={onMutateCard}
          actionContext={actionContext}
        />
      );
    default:
      return (
        <div className="cz-empty-state" {...surfaceAttrs}>
          不支持的卡片模具类型
        </div>
      );
  }
};
