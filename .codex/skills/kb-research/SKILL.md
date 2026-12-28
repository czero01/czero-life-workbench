---
name: kb-research
description: Perform multi-round Agentic RAG deep research across the local SQLite FTS5 knowledge base using kb_search and kb_get_doc, producing a chronological dossier with verifiable source citations and optional workbench write-back.
---

# Knowledge Base Deep Research Skill (跨源深挖与人物/项目档案技能)

Use this skill when the user asks open-ended, cross-source research questions ("整理我和王总最近三个月的全部往来与报价", "帮我回顾关于 AI Agent 课程的所有灵感与行业动态", "查一下去年在某某项目上的开销和讨论").

## Why Multi-Round Agentic RAG Matters

The local knowledge base (`core/kb/`) uses ultra-lightweight `node:sqlite` FTS5 with CJK unigram + bigram + English/number tokenization — zero local embedding overhead, millisecond speed. To achieve semantic recall for broad questions, decompose the query into **2–4 complementary keyword angles** and inspect full source documents before answering.

## Step-by-Step Workflow

### Step 1: Decompose Query & Identify Filters
Before calling `kb_search`, identify:
1. **Primary entity keywords**: person name, company, project codename, product, or amount.
2. **Synonyms & related terms**: e.g., for "合作报价", search both `"报价 预算 合同"` and `"合作 方案 排期"`.
3. **Optional structured filters**:
   - `connectorIds` (e.g., `["email-imap", "chat-stream", "local-docs"]`)
   - `author` (sender / author filter)
   - `dateFrom` / `dateTo` (`YYYY-MM-DD` or ISO timestamp)
   - `tags`

### Step 2: Execute Multi-Round `kb_search`
Run 2–4 focused `kb_search` calls (`limit: 6–10` each):
- Round 1: Exact person / project name across all connectors.
- Round 2: Topic / synonym expansion or time-bounded lookup.
- Round 3 *(if needed)*: Narrow by `connectorIds` (e.g., `calendar-bills` for financial figures, `email-imap` for formal agreements, `industry-radar` for external context).
- If results are unexpectedly sparse, call `connector_status` to check whether a relevant data source is disconnected or stale, and tell the user transparently.

### Step 3: Verify Full Context via `kb_get_doc`
Never rely solely on 1-line snippets for critical numbers, dates, or quotes:
- Call `kb_get_doc` (`{ docId, chunkRange? }`) on the top 3–5 most relevant documents to verify surrounding paragraphs, participants, and timestamps.

### Step 4: Synthesize a Verifiable Dossier
Present the answer clearly in Chinese (or the user's language) with:
1. **核心结论（TL;DR）**：3–5 bullet takeaways answering the user's question directly.
2. **跨源时间线（Chronological Timeline）**：Sorted by `occurredAt`, each entry citing source type + title + `[doc:<docId>]`.
3. **关键数据 / 风险与未闭环事项**：Exact amounts, commitments, discrepancies across sources, and pending follow-ups.
4. **来源清单**：Compact list of cited `docId`s so the user can open any original Markdown document in the Knowledge cabin.

### Step 5: Optional Workbench Write-Back
Only when the user asks to save the research or add follow-ups:
- Save follow-up tasks to `core-jarvis` (`cross-source-actions`) or `core-focus` (`today-top3`) via `workbench_upsert_data`.
- Save a structured dossier note to `core-jarvis` (`daily-briefing`), `core-inbox`, or a custom pack created via `workbench_create_custom_pack` using standard molds (`markdown-note` / `checklist-card`).
