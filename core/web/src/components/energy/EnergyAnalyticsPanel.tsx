import React, { useMemo, useState } from 'react';
import { BarChart3, Clock, LineChart, PieChart, X } from 'lucide-react';
import {
  CZeroChart,
  type PieChartPresetSpec,
  type TrendChartPresetSpec
} from '../../../../charts/index.js';
import {
  type ExerciseSubtotal,
  type WorkoutPieDimension,
  type WorkoutRangeKey,
  type WorkoutTrendMetric,
  buildPieBreakdown,
  buildTimeOfDayDistribution,
  buildTrendSeries,
  formatAmount
} from '../../../../energy/analytics.js';
import type { WorkoutStore } from '../../../../energy/types.js';

export interface EnergyAnalyticsPanelProps {
  store: WorkoutStore;
  todayIso: string;
  range: WorkoutRangeKey;
  onRangeChange: (next: WorkoutRangeKey) => void;
  exerciseFilter: string | null;
  onExerciseFilterChange: (exerciseId: string | null) => void;
  rangeSubtotals: readonly ExerciseSubtotal[];
  selectedDate: string;
  onSelectDate: (isoDate: string) => void;
}

const RANGE_OPTIONS: Array<{ key: WorkoutRangeKey; label: string }> = [
  { key: '7d', label: '近 7 天' },
  { key: '14d', label: '近 14 天' },
  { key: '30d', label: '近 30 天' },
  { key: 'all', label: '全部' }
];

const PIE_DIM_OPTIONS: Array<{ key: WorkoutPieDimension; label: string }> = [
  { key: 'count', label: '打卡次数' },
  { key: 'minutes', label: '估算时长' },
  { key: 'category', label: '运动分类' }
];

export const EnergyAnalyticsPanel: React.FC<EnergyAnalyticsPanelProps> = ({
  store,
  todayIso,
  range,
  onRangeChange,
  exerciseFilter,
  onExerciseFilterChange,
  rangeSubtotals,
  selectedDate,
  onSelectDate
}) => {
  const [pieDimension, setPieDimension] = useState<WorkoutPieDimension>('count');
  const [chartHoveredIndex, setChartHoveredIndex] = useState<number | null>(null);
  const [listHoveredIndex, setListHoveredIndex] = useState<number | null>(null);
  const [trendMode, setTrendMode] = useState<'checkins' | 'minutes' | 'exercise' | 'energy'>(
    'checkins'
  );
  const [trendChartType, setTrendChartType] = useState<'line' | 'bar'>('line');
  const [trendExerciseId, setTrendExerciseId] = useState<string>(
    () => store.exercises[0]?.id ?? 'running'
  );

  const effectiveTrendExerciseId = useMemo(() => {
    if (exerciseFilter && exerciseFilter !== 'all') return exerciseFilter;
    if (store.exercises.some((e) => e.id === trendExerciseId)) return trendExerciseId;
    return store.exercises[0]?.id ?? 'running';
  }, [exerciseFilter, store.exercises, trendExerciseId]);

  const effectiveTrendMetric = useMemo<WorkoutTrendMetric>(() => {
    if (trendMode === 'exercise') return `exercise:${effectiveTrendExerciseId}`;
    return trendMode;
  }, [trendMode, effectiveTrendExerciseId]);

  const pieData = useMemo(
    () => buildPieBreakdown(store, range, pieDimension, todayIso),
    [store, range, pieDimension, todayIso]
  );

  const trendSeries = useMemo(
    () =>
      buildTrendSeries(
        store,
        range,
        effectiveTrendMetric,
        todayIso,
        trendMode === 'exercise' || trendMode === 'energy' ? null : exerciseFilter
      ),
    [store, range, effectiveTrendMetric, todayIso, trendMode, exerciseFilter]
  );

  const timeBuckets = useMemo(
    () => buildTimeOfDayDistribution(store, range, todayIso, exerciseFilter),
    [store, range, todayIso, exerciseFilter]
  );

  const maxBucketCount = useMemo(
    () => Math.max(1, ...timeBuckets.map((b) => b.count)),
    [timeBuckets]
  );

  const pieChartSpec = useMemo<PieChartPresetSpec | null>(() => {
    if (pieData.slices.length === 0) return null;
    return {
      kind: 'pie',
      donut: true,
      title: '运动分布占比',
      unit: pieData.unit,
      showLegend: false,
      items: pieData.slices.map((s) => ({
        name: s.name,
        value: s.value,
        color: s.color,
        note: s.note
      }))
    };
  }, [pieData]);

  const activePieIndex = useMemo(() => {
    const idx = listHoveredIndex ?? chartHoveredIndex;
    if (idx === null || idx < 0 || idx >= pieData.slices.length) return null;
    return idx;
  }, [listHoveredIndex, chartHoveredIndex, pieData.slices.length]);

  const activePieSlice =
    activePieIndex !== null ? pieData.slices[activePieIndex] ?? null : null;

  const selectedDateIndex = useMemo(() => {
    const idx = trendSeries.points.findIndex((p) => p.isoDate === selectedDate);
    return idx >= 0 ? idx : null;
  }, [trendSeries.points, selectedDate]);

  const trendChartSpec = useMemo<TrendChartPresetSpec>(
    () => ({
      kind: 'trend',
      chartType: trendChartType,
      metricName: trendSeries.title,
      unit: trendSeries.unit,
      targetValue: trendSeries.targetValue,
      selectedIndex: selectedDateIndex,
      points: trendSeries.points.map((p) => ({
        date: p.date,
        value: p.value,
        ...(p.note ? { note: p.note } : {})
      }))
    }),
    [trendChartType, trendSeries, selectedDateIndex]
  );

  const activeFilterName = useMemo(() => {
    if (!exerciseFilter) return null;
    return store.exercises.find((e) => e.id === exerciseFilter)?.name ?? exerciseFilter;
  }, [exerciseFilter, store.exercises]);

  const hasAnyTrendValue =
    trendMode === 'energy'
      ? trendSeries.points.length > 0
      : trendSeries.points.some((p) => p.value > 0);

  return (
    <section className="cz-energy-analytics" aria-label="多维运动统计分析">
      <div className="cz-energy-section-bar">
        <div className="cz-energy-section-title-group">
          <h3>多维统计</h3>
          {activeFilterName && (
            <button
              type="button"
              className="cz-energy-filter-pill"
              onClick={() => onExerciseFilterChange(null)}
              title="点击清除项目筛选"
            >
              <span>筛选：{activeFilterName}</span>
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="cz-energy-segmented" role="tablist" aria-label="统计时间范围">
          {RANGE_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              role="tab"
              aria-selected={range === opt.key}
              className={`cz-energy-seg-btn${range === opt.key ? ' is-active' : ''}`}
              onClick={() => onRangeChange(opt.key)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="cz-energy-charts-grid">
        {/* Left: Donut / Pie Chart */}
        <article className="cz-energy-card cz-energy-pie-card">
          <div className="cz-energy-card-head">
            <div className="cz-energy-card-title">
              <PieChart size={15} aria-hidden="true" />
              <h4>运动占比分布</h4>
            </div>
            <div className="cz-energy-segmented is-compact" role="tablist" aria-label="饼图统计维度">
              {PIE_DIM_OPTIONS.map((dim) => (
                <button
                  key={dim.key}
                  type="button"
                  role="tab"
                  aria-selected={pieDimension === dim.key}
                  className={`cz-energy-seg-btn${pieDimension === dim.key ? ' is-active' : ''}`}
                  onClick={() => {
                    setPieDimension(dim.key);
                    setChartHoveredIndex(null);
                    setListHoveredIndex(null);
                  }}
                >
                  {dim.label}
                </button>
              ))}
            </div>
          </div>

          {pieChartSpec ? (
            <>
              <div className="cz-energy-pie-layout">
                <div className="cz-energy-donut-stage">
                  <CZeroChart
                    spec={pieChartSpec}
                    height={178}
                    accentToken="sage"
                    ariaLabel="运动项目分布饼图"
                    highlightedIndex={listHoveredIndex}
                    onDataPointHover={setChartHoveredIndex}
                    onDataPointClick={(evt) => {
                      if (pieDimension === 'category') return;
                      const slice = pieData.slices[evt.dataIndex];
                      if (!slice) return;
                      setTrendExerciseId(slice.id);
                      onExerciseFilterChange(
                        exerciseFilter === slice.id ? null : slice.id
                      );
                    }}
                  />
                  <div className="cz-energy-donut-center" aria-hidden="true">
                    {activePieSlice ? (
                      <>
                        <span className="cz-energy-donut-active-tag">
                          <span
                            className="cz-energy-dot is-xs"
                            style={{ backgroundColor: activePieSlice.color }}
                          />
                          <span>{activePieSlice.name}</span>
                        </span>
                        <div className="cz-energy-donut-kpi">
                          <strong
                            className={`cz-mono-num${
                              formatAmount(activePieSlice.value).length > 4
                                ? ' is-compact'
                                : ''
                            }`}
                          >
                            {formatAmount(activePieSlice.value)}
                          </strong>
                          <span>{activePieSlice.unit}</span>
                        </div>
                        <span className="cz-energy-donut-sub cz-mono-num">
                          占 {Math.round(activePieSlice.ratio * 100)}%
                        </span>
                      </>
                    ) : (
                      <>
                        <div className="cz-energy-donut-kpi">
                          <strong
                            className={`cz-mono-num${
                              formatAmount(pieData.total).length > 4 ? ' is-compact' : ''
                            }`}
                          >
                            {formatAmount(pieData.total)}
                          </strong>
                          <span>{pieData.unit}</span>
                        </div>
                        <span className="cz-energy-donut-sub">{pieData.centerLabel}</span>
                      </>
                    )}
                  </div>
                </div>

                <div
                  className={`cz-energy-pie-breakdown${
                    pieData.slices.length === 1 ? ' is-single' : ''
                  }`}
                  aria-label="运动占比明细"
                >
                  {pieData.slices.map((slice, idx) => {
                    const pct = Math.round(slice.ratio * 100);
                    const isInteractive = pieDimension !== 'category';
                    const isFiltered = isInteractive && exerciseFilter === slice.id;
                    const isHovered = activePieIndex === idx;
                    const itemClass = [
                      'cz-energy-breakdown-item',
                      isInteractive ? 'is-interactive' : '',
                      isFiltered ? 'is-active' : '',
                      isHovered ? 'is-hovered' : ''
                    ]
                      .filter(Boolean)
                      .join(' ');
                    const itemStyle = {
                      '--slice-color': slice.color
                    } as React.CSSProperties;

                    const content = (
                      <>
                        <div className="cz-energy-breakdown-top">
                          <span className="cz-energy-breakdown-name-wrap">
                            <span
                              className="cz-energy-dot is-sm"
                              style={{ backgroundColor: slice.color }}
                              aria-hidden="true"
                            />
                            <span className="cz-energy-breakdown-name">{slice.name}</span>
                          </span>
                          <span className="cz-energy-breakdown-nums">
                            <strong className="cz-mono-num">
                              {formatAmount(slice.value)}
                              <small>{slice.unit}</small>
                            </strong>
                            <span className="cz-energy-breakdown-pct cz-mono-num">
                              {pct}%
                            </span>
                          </span>
                        </div>
                        <div className="cz-energy-breakdown-track" aria-hidden="true">
                          <span
                            className="cz-energy-breakdown-fill"
                            style={{ width: `${Math.max(4, pct)}%` }}
                          />
                        </div>
                        {slice.note && (
                          <span className="cz-energy-breakdown-meta">{slice.note}</span>
                        )}
                      </>
                    );

                    if (isInteractive) {
                      return (
                        <button
                          key={slice.id}
                          type="button"
                          className={itemClass}
                          style={itemStyle}
                          aria-pressed={isFiltered}
                          title={`点击${isFiltered ? '取消' : ''}筛选「${slice.name}」并联动右侧趋势`}
                          onMouseEnter={() => setListHoveredIndex(idx)}
                          onMouseLeave={() =>
                            setListHoveredIndex((prev) => (prev === idx ? null : prev))
                          }
                          onFocus={() => setListHoveredIndex(idx)}
                          onBlur={() =>
                            setListHoveredIndex((prev) => (prev === idx ? null : prev))
                          }
                          onClick={() => {
                            setTrendExerciseId(slice.id);
                            onExerciseFilterChange(isFiltered ? null : slice.id);
                          }}
                        >
                          {content}
                        </button>
                      );
                    }

                    return (
                      <div
                        key={slice.id}
                        className={itemClass}
                        style={itemStyle}
                        onMouseEnter={() => setListHoveredIndex(idx)}
                        onMouseLeave={() =>
                          setListHoveredIndex((prev) => (prev === idx ? null : prev))
                        }
                      >
                        {content}
                      </div>
                    );
                  })}
                </div>
              </div>

              {pieDimension === 'category' && rangeSubtotals.length > 0 ? (
                <div className="cz-energy-subtotal-strip" aria-label="周期单项累计实量">
                  {rangeSubtotals.slice(0, 6).map((item) => {
                    const isFocused = exerciseFilter === item.exerciseId;
                    return (
                      <button
                        key={item.exerciseId}
                        type="button"
                        className={`cz-energy-subtotal-chip${isFocused ? ' is-active' : ''}`}
                        onClick={() => {
                          setTrendExerciseId(item.exerciseId);
                          setTrendMode('exercise');
                          onExerciseFilterChange(isFocused ? null : item.exerciseId);
                        }}
                        title={`点击查看「${item.exerciseName}」专属趋势曲线`}
                      >
                        <span
                          className="cz-energy-dot is-sm"
                          style={{ backgroundColor: item.color }}
                          aria-hidden="true"
                        />
                        <span className="cz-energy-subtotal-name">{item.exerciseName}</span>
                        <strong className="cz-mono-num">
                          {formatAmount(item.totalAmount)} {item.unit}
                        </strong>
                        <small className="cz-mono-num">{item.count}次</small>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="cz-energy-chart-hint">
                  点击环段或右侧项目，可联动筛选并聚焦单项运动走势。
                </p>
              )}
            </>
          ) : (
            <div className="cz-energy-empty-chart">
              <p>当前周期还没有运动打卡记录</p>
              <span>点上方任意快捷档位打卡后，这里会立刻生成多维占比饼图。</span>
            </div>
          )}
        </article>

        {/* Right: Multi-dimensional Trend Line / Bar Chart */}
        <article className="cz-energy-card">
          <div className="cz-energy-card-head">
            <div className="cz-energy-card-title">
              {trendChartType === 'line' ? (
                <LineChart size={15} aria-hidden="true" />
              ) : (
                <BarChart3 size={15} aria-hidden="true" />
              )}
              <h4>{trendSeries.title}</h4>
            </div>

            <div className="cz-energy-trend-controls">
              <div className="cz-energy-segmented is-compact" role="tablist" aria-label="趋势指标切换">
                <button
                  type="button"
                  role="tab"
                  aria-selected={trendMode === 'checkins'}
                  className={`cz-energy-seg-btn${trendMode === 'checkins' ? ' is-active' : ''}`}
                  onClick={() => setTrendMode('checkins')}
                >
                  打卡次
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={trendMode === 'minutes'}
                  className={`cz-energy-seg-btn${trendMode === 'minutes' ? ' is-active' : ''}`}
                  onClick={() => setTrendMode('minutes')}
                >
                  时长
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={trendMode === 'exercise'}
                  className={`cz-energy-seg-btn${trendMode === 'exercise' ? ' is-active' : ''}`}
                  onClick={() => setTrendMode('exercise')}
                >
                  单项量
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={trendMode === 'energy'}
                  className={`cz-energy-seg-btn${trendMode === 'energy' ? ' is-active' : ''}`}
                  onClick={() => setTrendMode('energy')}
                >
                  精力分
                </button>
              </div>

              <div className="cz-energy-chart-type-toggle" role="group" aria-label="图表形态">
                <button
                  type="button"
                  className={`cz-energy-icon-toggle${trendChartType === 'line' ? ' is-active' : ''}`}
                  title="曲线图"
                  aria-label="切换为曲线图"
                  aria-pressed={trendChartType === 'line'}
                  onClick={() => setTrendChartType('line')}
                >
                  <LineChart size={13} />
                </button>
                <button
                  type="button"
                  className={`cz-energy-icon-toggle${trendChartType === 'bar' ? ' is-active' : ''}`}
                  title="柱状图"
                  aria-label="切换为柱状图"
                  aria-pressed={trendChartType === 'bar'}
                  onClick={() => setTrendChartType('bar')}
                >
                  <BarChart3 size={13} />
                </button>
              </div>
            </div>
          </div>

          {trendMode === 'exercise' && store.exercises.length > 0 && (
            <div className="cz-energy-exercise-trend-bar">
              {store.exercises.map((ex) => {
                const active = effectiveTrendExerciseId === ex.id;
                return (
                  <button
                    key={ex.id}
                    type="button"
                    className={`cz-energy-mini-chip${active ? ' is-active' : ''}`}
                    onClick={() => {
                      setTrendExerciseId(ex.id);
                      if (exerciseFilter) onExerciseFilterChange(ex.id);
                    }}
                  >
                    <span
                      className="cz-energy-dot is-xs"
                      style={{ backgroundColor: ex.color ?? '#359463' }}
                      aria-hidden="true"
                    />
                    <span>
                      {ex.name} ({ex.unit})
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {hasAnyTrendValue ? (
            <>
              <div className="cz-energy-chart-stage">
                <CZeroChart
                  spec={trendChartSpec}
                  height={224}
                  accentToken="sage"
                  ariaLabel={`${trendSeries.title}趋势图`}
                  onDataPointClick={(evt) => {
                    const clicked = trendSeries.points[evt.dataIndex];
                    if (clicked) {
                      onSelectDate(clicked.isoDate);
                    }
                  }}
                />
              </div>
              <p className="cz-energy-chart-hint">
                点击任意一天的数据点，可在下方日历与时间轴中直接查看当天明细。
              </p>
            </>
          ) : (
            <div className="cz-energy-empty-chart">
              <p>
                {trendMode === 'energy'
                  ? '当前周期还没有每日精力打分记录'
                  : `当前周期还没有「${trendSeries.title}」记录`}
              </p>
              <span>
                {trendMode === 'energy'
                  ? '在上方「今日精力状态」或下方任意日期记录 1–10 精力分即可生成曲线。'
                  : '打卡一次后即可看到每日走势曲线与目标参考线。'}
              </span>
            </div>
          )}
        </article>
      </div>

      {/* Compact Time-of-Day Habit Breakdown */}
      {timeBuckets.some((b) => b.count > 0) && (
        <div className="cz-energy-timeslot-bar" aria-label="打卡时段分布">
          <div className="cz-energy-timeslot-head">
            <Clock size={14} aria-hidden="true" />
            <span>打卡时段分布</span>
          </div>
          <div className="cz-energy-timeslot-grid">
            {timeBuckets.map((bucket) => {
              const pct = Math.round((bucket.count / maxBucketCount) * 100);
              return (
                <div key={bucket.id} className="cz-energy-timeslot-item">
                  <div className="cz-energy-timeslot-meta">
                    <strong>{bucket.label}</strong>
                    <small>{bucket.rangeLabel}</small>
                    <span className="cz-mono-num">{bucket.count} 次</span>
                  </div>
                  <div className="cz-energy-timeslot-track" aria-hidden="true">
                    <span style={{ width: `${bucket.count > 0 ? Math.max(8, pct) : 0}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
};
