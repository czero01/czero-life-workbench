import type { KbReranker, KbSearchHit, ParsedKbSearchQuery } from './types.js';

/**
 * Source-aware half-life (days) for gentle recency weighting.
 * Evergreen personal notes decay slowly, while external feeds and chats favor fresher items.
 */
const CONNECTOR_HALF_LIFE_DAYS: Record<string, number> = {
  'local-docs': 365,
  'email-imap': 90,
  'work-collab': 90,
  'calendar-bills': 90,
  'creator-accounts': 120,
  'chat-stream': 45,
  'agent-logs': 45,
  'industry-radar': 21
};

/**
 * Gentle first-party trust prior so curated personal notes & emails slightly edge out
 * high-volume external RSS feeds or verbose session logs on near-ties.
 */
const CONNECTOR_SOURCE_PRIOR: Record<string, number> = {
  'local-docs': 1.05,
  'email-imap': 1.03,
  'work-collab': 1.03,
  'calendar-bills': 1.0,
  'creator-accounts': 1.0,
  'chat-stream': 1.0,
  'agent-logs': 0.96,
  'industry-radar': 0.93
};

function computeRecencyMultiplier(occurredAt: string, connectorId: string, nowMs: number): number {
  const ts = Date.parse(occurredAt);
  if (!Number.isFinite(ts)) return 1.0;
  const ageDays = Math.max(0, (nowMs - ts) / 86_400_000);
  const halfLife = CONNECTOR_HALF_LIFE_DAYS[connectorId] ?? 90;
  // Gentle 0%..+8% recency boost so true semantic/BM25 relevance always dominates
  const decay = Math.exp((-Math.LN2 * ageDays) / halfLife);
  return 1 + 0.08 * decay;
}

/**
 * Built-in zero-cost multi-source reranker combining raw lexical/hybrid relevance with
 * gentle source-aware recency decay and first-party source priors.
 */
export function createDefaultKbReranker(options?: { now?: () => number }): KbReranker {
  const getNow = options?.now ?? (() => Date.now());

  return {
    name: 'czero-multisource-reranker-v1',
    rerank(query: ParsedKbSearchQuery, hits: KbSearchHit[]): KbSearchHit[] {
      // Browse mode (blank query) is already ordered strictly chronologically by occurred_at DESC
      if (!query.query.trim() || hits.length <= 1) {
        return hits;
      }

      const nowMs = getNow();
      const rescored = hits.map((hit, idx) => {
        const prior = CONNECTOR_SOURCE_PRIOR[hit.connectorId] ?? 1.0;
        const recency = computeRecencyMultiplier(hit.occurredAt, hit.connectorId, nowMs);
        // Hybrid hits confirmed by BOTH lexical and semantic engines receive a small confidence bonus
        const hybridBonus = hit.matchType === 'hybrid' ? 1.06 : 1.0;
        const adjustedScore = Number((hit.score * prior * recency * hybridBonus).toFixed(6));
        return {
          hit: {
            ...hit,
            score: adjustedScore
          },
          originalIndex: idx
        };
      });

      rescored.sort((a, b) => {
        if (b.hit.score !== a.hit.score) {
          return b.hit.score - a.hit.score;
        }
        const timeCmp = b.hit.occurredAt.localeCompare(a.hit.occurredAt);
        if (timeCmp !== 0) return timeCmp;
        return a.originalIndex - b.originalIndex;
      });

      return rescored.map((entry) => entry.hit);
    }
  };
}
