import React, { useState } from 'react';
import type { RecipeStepsPayload } from '../schema/molds.js';

export interface RecipeStepsMoldProps {
  data: RecipeStepsPayload;
  compact?: boolean;
}

export const RecipeStepsMold: React.FC<RecipeStepsMoldProps> = ({
  data,
  compact = false
}) => {
  const [expandedStep, setExpandedStep] = useState<number | null>(
    compact ? null : 1
  );

  const sortedSteps = [...data.steps].sort((a, b) => a.stepNumber - b.stepNumber);
  const stepsToRender = compact ? sortedSteps.slice(0, 4) : sortedSteps;

  return (
    <div className="cz-mold cz-recipe-mold" data-mold="recipe-steps">
      {/* Recessed Culinary Telemetry Strip */}
      <div className="cz-recipe-hud">
        <div className="cz-recipe-hud-cell">
          <span className="cz-recipe-hud-label">预计耗时</span>
          <strong className="cz-recipe-hud-val cz-mono-num">{data.prepTimeMinutes}m</strong>
        </div>
        {typeof data.calories === 'number' && (
          <div className="cz-recipe-hud-cell">
            <span className="cz-recipe-hud-label">估算热量</span>
            <strong className="cz-recipe-hud-val cz-mono-num">{data.calories} kcal</strong>
          </div>
        )}
        {typeof data.servings === 'number' && (
          <div className="cz-recipe-hud-cell">
            <span className="cz-recipe-hud-label">出品分量</span>
            <strong className="cz-recipe-hud-val cz-mono-num">{data.servings} 份</strong>
          </div>
        )}
      </div>

      {data.tags.length > 0 && (
        <div className="cz-recipe-tags">
          {data.tags.map((tag) => (
            <span key={tag} className="cz-recipe-tag">
              #{tag}
            </span>
          ))}
        </div>
      )}

      {data.ingredients.length > 0 && (
        <div className="cz-recipe-ingredients">
          <div className="cz-section-mini-label">食材 / 装备清单</div>
          <div className="cz-ingredient-chips">
            {data.ingredients.map((ing, idx) => (
              <span
                key={`${ing.name}-${idx}`}
                className={`cz-ingredient-chip${
                  ing.inStock === true
                    ? ' is-in-stock'
                    : ing.inStock === false
                      ? ' is-missing'
                      : ''
                }`}
              >
                <span className="cz-ingredient-state" aria-hidden="true">
                  {ing.inStock === true ? '✓' : ing.inStock === false ? '缺' : '·'}
                </span>
                <span className="cz-ingredient-name">{ing.name}</span>
                {ing.amount && (
                  <span className="cz-ingredient-amt cz-mono-num">{ing.amount}</span>
                )}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="cz-ticket-perforation" aria-hidden="true">
        <span className="cz-ticket-perf-label cz-mono-num">烹饪步骤</span>
      </div>

      <ol className="cz-recipe-steps-list">
        {stepsToRender.map((step) => {
          const isExpanded = !compact || expandedStep === step.stepNumber;
          return (
            <li
              key={step.stepNumber}
              className={`cz-recipe-step${isExpanded ? ' is-expanded' : ''}`}
            >
              <button
                type="button"
                className="cz-recipe-step-header"
                onClick={(e) => {
                  if (!compact) return;
                  e.stopPropagation();
                  setExpandedStep((prev) =>
                    prev === step.stepNumber ? null : step.stepNumber
                  );
                }}
              >
                <span className="cz-step-number cz-mono-num">
                  {step.stepNumber}
                </span>
                <span className="cz-step-title">
                  {step.title || `步骤 ${step.stepNumber}`}
                </span>
                {typeof step.durationMinutes === 'number' && (
                  <span className="cz-step-duration cz-mono-num">
                    {step.durationMinutes}m
                  </span>
                )}
              </button>
              <p
                className={`cz-recipe-step-instruction${isExpanded ? '' : ' is-clamped'}`}
              >
                {step.instruction}
              </p>
            </li>
          );
        })}
      </ol>

      {data.tips && (
        <div className="cz-recipe-tips">
          <span className="cz-recipe-tips-icon" aria-hidden="true">✦</span>
          <span>{data.tips}</span>
        </div>
      )}
    </div>
  );
};
