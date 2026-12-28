import { SourceIcon } from './SourceIcon.js';
import { LockKeyhole, Compass, Zap, Search, Sparkles } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import {
  fetchDoctorReport,
  fetchLocalClis,
  seedDemoSandbox
} from '../hooks/useV2Api.js';
import type {
  CliDetectionReport,
  DemoSeedResponse,
  DoctorReport
} from '../types/v2.js';

export interface FirstRunTourModalProps {
  open: boolean;
  kbDocCount: number;
  onClose: () => void;
  onSeededDemo: () => void;
  onOpenConnectorWizard: (connectorId: string) => void;
  onTryKnowledgeSearch: (query: string) => void;
  onOpenJarvisChat: () => void;
}

const TOUR_STEPS = [
  { id: 'welcome', shortLabel: '认识贾维斯' },
  { id: 'data', shortLabel: '接入数据' },
  { id: 'launch', shortLabel: '开始使用' }
] as const;

const QUICK_CONNECTOR_CARDS = [
  {
    id: 'email-imap',
    title: '163 / QQ 邮箱',
    desc: '60 秒填入 IMAP 授权码，自动只读归档并过滤验证码'
  },
  {
    id: 'local-docs',
    title: '本地笔记文件夹',
    desc: '接入 Obsidian / Word / PDF / 微信读书导出目录'
  },
  {
    id: 'industry-radar',
    title: '行业关键词雷达',
    desc: '零成本订阅 RSS 与行业关键词公开动态'
  }
];

export const FirstRunTourModal: React.FC<FirstRunTourModalProps> = ({
  open,
  kbDocCount,
  onClose,
  onSeededDemo,
  onOpenConnectorWizard,
  onTryKnowledgeSearch,
  onOpenJarvisChat
}) => {
  const [step, setStep] = useState(0);
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [cliReport, setCliReport] = useState<CliDetectionReport | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [seedResult, setSeedResult] = useState<DemoSeedResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setStep(0);
    setErrorMsg(null);
    let cancelled = false;

    Promise.allSettled([fetchDoctorReport(), fetchLocalClis()]).then(
      ([docRes, cliRes]) => {
        if (cancelled) return;
        if (docRes.status === 'fulfilled') setDoctor(docRes.value);
        if (cliRes.status === 'fulfilled') setCliReport(cliRes.value);
      }
    );

    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !seeding) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, seeding, onClose]);

  if (!open) return null;

  const handleSeedDemo = async () => {
    setSeeding(true);
    setErrorMsg(null);
    try {
      const res = await seedDemoSandbox({ enableJarvisPack: true });
      setSeedResult(res);
      onSeededDemo();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSeeding(false);
    }
  };

  const availableCliNames = (cliReport?.clis ?? [])
    .filter((c) => c.available)
    .map((c) => c.name);

  return (
    <div
      className="cz-backdrop is-center"
      role="dialog"
      aria-modal="true"
      aria-label="新手初次使用引导"
      onClick={() => {
        if (!seeding) onClose();
      }}
    >
      <div className="cz-tour-modal" onClick={(e) => e.stopPropagation()}>
        <div className="cz-tour-head">
          <div>
            <div className="cz-section-mini-label">
              C-ZERO LIFEOS
            </div>
            <h2 className="cz-tour-title">工作台使用指南</h2>
          </div>
          <button
            type="button"
            className="cz-btn cz-btn-ghost cz-btn-compact"
            disabled={seeding}
            onClick={onClose}
          >
            跳过引导
          </button>
        </div>

        {/* 3-Step Progress Bar */}
        <div className="cz-wizard-stepper" role="tablist" aria-label="新手引导步骤">
          {TOUR_STEPS.map((s, idx) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={step === idx}
              className={`cz-wizard-step-pill${step === idx ? ' is-active' : ''}${
                idx < step ? ' is-done' : ''
              }`}
              onClick={() => setStep(idx)}
            >
              <span className="cz-wizard-step-num cz-mono-num">
                {idx < step ? '✓' : idx + 1}
              </span>
              <span className="cz-wizard-step-name">{s.shortLabel}</span>
            </button>
          ))}
        </div>

        <div className="cz-tour-body">
          {errorMsg && (
            <div className="cz-card-error" role="alert">
              {errorMsg}
            </div>
          )}

          {/* STEP 1: Welcome & Live Environment Check */}
          {step === 0 && (
            <div className="cz-tour-panel">
              <h3 className="cz-tour-step-title">欢迎认识你的本地贾维斯</h3>
              <p className="cz-muted-text">
                只需要 2 分钟，无需懂代码、无需购买额外模型 API Key，就能拥有属于自己的跨源记忆与私人指挥台。
              </p>

              <div className="cz-tour-feature-grid">
                <div className="cz-tour-feature-card">
                  <span className="cz-tour-feature-icon" aria-hidden="true">
                    <LockKeyhole />
                  </span>
                  <strong>纯本地隐私安全</strong>
                  <p>
                    邮件、笔记和账单保存在本机。使用外部 AI 时，请留意带入对话的内容。
                  </p>
                </div>
                <div className="cz-tour-feature-card">
                  <span className="cz-tour-feature-icon" aria-hidden="true">
                    <Zap />
                  </span>
                  <strong>0 额外模型 API Key</strong>
                  <p>
                    直接复用本机已登录的 Codex / Claude Code / OpenCode，或通过 MCP 接入 WorkBuddy / DeepSeek Harness / Cursor。
                  </p>
                </div>
                <div className="cz-tour-feature-card">
                  <span className="cz-tour-feature-icon" aria-hidden="true">
                    <Compass />
                  </span>
                  <strong>四大工作舱协同</strong>
                  <p>
                    「工作台」看全局、「连接器」采数据、「知识库」毫秒检索、「自动巡航」管定时。按 ⌘ / Ctrl + K 打开贾维斯。
                  </p>
                </div>
              </div>

              {/* Live Doctor & CLI Readiness Bar */}
              <div className="cz-tour-readiness-box">
                <div className="cz-section-mini-label">本机环境实时探测</div>
                <div className="cz-tour-readiness-pills">
                  <span
                    className={`cz-status-pill ${
                      doctor?.overallStatus === 'error' ? 'is-error' : 'is-ok'
                    }`}
                  >
                    <span className="cz-status-dot" aria-hidden="true" />
                    {doctor
                      ? `核心内核 ${doctor.summary.pass}/${doctor.summary.total} 项通过 (${doctor.nodeVersion})`
                      : '正在体检本机内核...'}
                  </span>

                  <span
                    className={`cz-status-pill ${
                      availableCliNames.length > 0 ? 'is-ok' : 'is-warn'
                    }`}
                  >
                    <span className="cz-status-dot" aria-hidden="true" />
                    {cliReport
                      ? availableCliNames.length > 0
                        ? `探测到本机 CLI：${availableCliNames.join(' / ')}`
                        : '未检测到命令行 CLI（支持 WorkBuddy / Cursor 一键 MCP 接入）'
                      : '正在探测本机 AI CLI...'}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: Light up First Knowledge Data in 10s */}
          {step === 1 && (
            <div className="cz-tour-panel">
              <h3 className="cz-tour-step-title">10 秒点亮首批知识库数据</h3>
              <p className="cz-muted-text">
                可以先载入演示数据，也可以从下方选择自己的数据源。
              </p>

              <div className="cz-tour-demo-hero">
                <div>
                  <div className="cz-section-mini-label">演示空间</div>
                  <strong>一键载入 16 条跨源演示数据</strong>
                  <p className="cz-muted-text">
                    内置模拟邮件、项目笔记、行业雷达、自媒体复盘、客户对话与个人账单，并自动开启「贾维斯情报舱」看板。
                  </p>
                </div>

                <button
                  type="button"
                  className="cz-btn is-primary"
                  disabled={seeding}
                  onClick={() => void handleSeedDemo()}
                >
                  {seeding
                    ? '正在载入演示数据...'
                    : seedResult
                      ? `✓ 已载入 ${seedResult.seededCount} 条演示数据`
                      : '✦ 载入 16 条演示数据（含邮件/笔记/雷达/自媒体/对话/账单）'}
                </button>
              </div>

              {(seedResult || kbDocCount > 0) && (
                <div className="cz-wizard-result-banner is-ok" role="status">
                  <div className="cz-wizard-result-title">
                    ✓ 本地知识库已就绪（当前共有{' '}
                    {seedResult?.kbStats?.totalDocuments ?? kbDocCount} 篇可检索文档）
                  </div>
                  <p>试试检索文档，或带着片段向贾维斯提问。</p>
                </div>
              )}

              <div className="cz-tour-quick-connectors">
                <div className="cz-section-mini-label">或者直接接入你自己的真实数据源</div>
                <div className="cz-tour-feature-grid">
                  {QUICK_CONNECTOR_CARDS.map((card) => (
                    <button
                      key={card.id}
                      type="button"
                      className="cz-tour-shortcut-card"
                      onClick={() => {
                        onClose();
                        onOpenConnectorWizard(card.id);
                      }}
                    >
                      <span className="cz-tour-feature-icon" aria-hidden="true">
                        <SourceIcon id={card.id} />
                      </span>
                      <strong>{card.title}</strong>
                      <p>{card.desc}</p>
                      <span className="cz-tour-shortcut-cta">打开分步向导 →</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: Instant Experience Launchpad */}
          {step === 2 && (
            <div className="cz-tour-panel">
              <h3 className="cz-tour-step-title">马上体验跨源检索与贾维斯对话</h3>
              <p className="cz-muted-text">
                一切准备就绪！选一个入口立刻感受 C-Zero LifeOS v2.0，之后随时可点个人菜单中的「新手引导」重温。
              </p>

              <div className="cz-tour-launch-grid">
                <button
                  type="button"
                  className="cz-tour-launch-card"
                  onClick={() => {
                    onClose();
                    onTryKnowledgeSearch('报价单');
                  }}
                >
                  <span className="cz-tour-feature-icon" aria-hidden="true">
                    <Search />
                  </span>
                  <strong>去知识库搜“报价单”</strong>
                  <p>
                    体验 SQLite FTS5 中文二元分词高亮检索，并一键把命中片段「带入对话深问」。
                  </p>
                  <span className="cz-btn is-primary cz-btn-compact">
                    立即搜索体验 →
                  </span>
                </button>

                <button
                  type="button"
                  className="cz-tour-launch-card"
                  onClick={() => {
                    onClose();
                    onOpenJarvisChat();
                  }}
                >
                  <span className="cz-tour-feature-icon" aria-hidden="true">
                    <Sparkles />
                  </span>
                  <strong>打开贾维斯全屏对话</strong>
                  <p>
                    随时按 <code>Cmd/Ctrl + K</code> 或点击「问问贾维斯」，与你的本地 AI 跨源对话。
                  </p>
                  <span className="cz-btn is-primary cz-btn-compact">
                    打开贾维斯对话 →
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="cz-wizard-foot">
          <div className="cz-wizard-foot-left">
            {step > 0 && (
              <button
                type="button"
                className="cz-btn"
                disabled={seeding}
                onClick={() => setStep((s) => Math.max(0, s - 1))}
              >
                ← 上一步
              </button>
            )}
          </div>

          <div className="cz-wizard-foot-right">
            {step < TOUR_STEPS.length - 1 ? (
              <button
                type="button"
                className="cz-btn is-primary"
                disabled={seeding}
                onClick={() => setStep((s) => Math.min(TOUR_STEPS.length - 1, s + 1))}
              >
                下一步 →
              </button>
            ) : (
              <button
                type="button"
                className="cz-btn is-primary"
                onClick={onClose}
              >
                完成指引，进入工作台 →
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
