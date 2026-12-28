import React from 'react';
import type { ChecklistPayload } from '../schema/molds.js';

export type MoldToggleHandler = (
  packId: string,
  cardId: string,
  itemId: string,
  nextChecked?: boolean
) => void | Promise<void>;

export interface ChecklistCardMoldProps {
  packId: string;
  cardId: string;
  data: ChecklistPayload;
  compact?: boolean;
  onToggleItem?: MoldToggleHandler;
}

const PRIORITY_LABELS: Record<'high' | 'normal' | 'low', string> = {
  high: '重要',
  normal: '常规',
  low: '顺手'
};

export const ChecklistCardMold: React.FC<ChecklistCardMoldProps> = ({
  packId,
  cardId,
  data,
  compact = false,
  onToggleItem
}) => {
  const allItems = data.groups.flatMap((g) => g.items);
  const totalCount = allItems.length;
  const completedCount = allItems.filter((i) => i.checked).length;
  const percentage = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  return (
    <div className="cz-mold cz-checklist-mold" data-mold="checklist-card">
      {data.showProgress !== false && !compact && (
        <div
          className="cz-checklist-dial"
          role="progressbar"
          aria-label="完成进度"
          aria-valuenow={percentage}
          aria-valuetext={`已完成 ${completedCount} 项，共 ${totalCount} 项`}
          title={`已完成 ${percentage}%`}
        >
          <svg viewBox="0 0 52 52" fill="none" strokeWidth="4" aria-hidden="true">
            <circle cx="26" cy="26" r="23" stroke="var(--cz-bg-surface-muted)" />
            {completedCount > 0 && (
              <circle cx="26" cy="26" r="23" stroke="var(--cz-card-accent)"
                strokeLinecap="round" pathLength="100" strokeDasharray="100"
                strokeDashoffset={100 - percentage} transform="rotate(-90 26 26)" />
            )}
          </svg>
          {totalCount > 99
            ? <span>{percentage}%</span>
            : <span><strong>{completedCount}</strong>/{totalCount}</span>}
        </div>
      )}
      {data.showProgress !== false && compact && (
        <div className="cz-checklist-progress">
          <div className="cz-checklist-progress-meta">
            <span className="cz-checklist-progress-label">完成进度</span>
            <span className="cz-checklist-progress-stat cz-mono-num">
              <strong>{completedCount}</strong>
              <span className="cz-muted-text">/{totalCount}</span>
              <span className="cz-checklist-pct">{percentage}%</span>
            </span>
          </div>
          <div
            className="cz-progress-track"
            role="progressbar"
            aria-valuenow={percentage}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="cz-progress-fill"
              style={{ width: `${percentage}%` }}
            />
          </div>
        </div>
      )}

      <div className="cz-checklist-groups">
        {data.groups.map((group) => {
          const itemsToShow = compact ? group.items.slice(0, 5) : group.items;
          const groupDone = group.items.filter((i) => i.checked).length;
          return (
            <div key={group.id} className="cz-checklist-group">
              <div className="cz-checklist-group-header">
                <span className="cz-checklist-group-label">{group.label}</span>
                <span className="cz-checklist-group-count cz-mono-num">
                  {groupDone}/{group.items.length}
                </span>
              </div>
              <ul className="cz-checklist-list">
                {itemsToShow.map((item) => {
                  const priority = item.priority ?? 'normal';
                  return (
                    <li
                      key={item.id}
                      className={`cz-checklist-item${item.checked ? ' is-checked' : ''} is-priority-${priority}`}
                    >
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={item.checked}
                        className="cz-checklist-toggle"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleItem?.(packId, cardId, item.id, !item.checked);
                        }}
                      >
                        <span
                          className="cz-checkbox-box"
                          data-checked={item.checked ? 'true' : 'false'}
                          aria-hidden="true"
                        >
                          {item.checked ? '✓' : ''}
                        </span>
                        <span className="cz-checklist-text-wrap">
                          <span className="cz-checklist-line">
                            <span className="cz-checklist-text">{item.text}</span>
                            {item.due && (
                              <span className="cz-checklist-due cz-mono-num">
                                {item.due}
                              </span>
                            )}
                          </span>
                          {(item.meta || priority !== 'normal') && (
                            <span className="cz-checklist-meta-row">
                              {priority !== 'normal' && (
                                <span
                                  className={`cz-priority-tag is-${priority}`}
                                >
                                  <span className="cz-priority-dot" aria-hidden="true" />
                                  {PRIORITY_LABELS[priority]}
                                </span>
                              )}
                              {item.meta && (
                                <span className="cz-meta-tag">
                                  {item.meta}
                                </span>
                              )}
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {compact && group.items.length > itemsToShow.length && (
                <div className="cz-muted-text cz-more-hint">
                  还有 {group.items.length - itemsToShow.length} 项（点开查看全部）
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
