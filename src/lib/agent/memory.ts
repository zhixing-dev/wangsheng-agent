/**
 * 记忆模块（P1）。
 *
 * 三层记忆，各管各的：
 *  1. 工作记忆  —— 最近 N 条原文，loop.ts 直接塞进 messages
 *  2. 情节摘要  —— 滑出窗口的旧对话，蒸成几行（唯一花 token 的一层）
 *  3. 事件账本  —— 玩家出示过什么。确定性提取，零 token、零幻觉
 *
 * 服务端保持无状态：摘要和账本都由前端持有、随请求回传。
 * 这样部署到 Serverless 也不用 Redis，且同一份历史可以复现同一份记忆。
 */

import type { Evidence, MemoryEvent, SessionMemory, Turn } from "./types";

/** 有摘要之后，原文窗口可以从 16 条缩到 8 条 —— 这才是记忆模块省下来的地方 */
export const RECENT_WITH_MEMORY = 8;

/** 攒够这么多条旧对话才蒸一次，避免出现"摘要比原文还长"的荒唐情况 */
export const DISTILL_BATCH = 12;

/** 一次摘要的字符上限，超了直接截断，别让它把上下文吃掉 */
export const SUMMARY_MAX_CHARS = 300;

/**
 * 事件账本：从玩家说过的话里确定性提取"他有没有出示/提到某件物证"。
 * 不用模型，所以永远不会编造玩家没做的事。
 */
export function extractEvidenceEvents(history: Turn[], evidence: Evidence[] = []): MemoryEvent[] {
  const seen = new Set<string>();
  const events: MemoryEvent[] = [];
  let playerTurn = -1;

  for (const turn of history) {
    if (turn.role !== "player") continue;
    playerTurn += 1;

    for (const item of evidence) {
      if (seen.has(item.id)) continue;
      if (item.aliases.some((alias) => alias && turn.text.includes(alias))) {
        seen.add(item.id);
        events.push({
          turn: playerTurn,
          kind: "evidence",
          text: `提到了「${item.name}」`,
          evidenceId: item.id,
        });
      }
    }
  }

  return events;
}

/** 把摘要 + 账本拼成 system prompt 里的一段 */
export function memoryBlock(memory: {
  summary?: string;
  events?: MemoryEvent[];
}): string {
  const parts: string[] = [];

  const summary = memory.summary?.trim();
  if (summary) {
    parts.push(`## 前情（你亲身经历过的，别主动复述，但玩家再提相关的事你要接得上）\n${summary}`);
  }

  if (memory.events?.length) {
    const lines = memory.events.map((event) => `- 第${event.turn + 1}轮，玩家${event.text}`);
    parts.push(
      `## 玩家已经在你面前做过的事（他再提起时，你知道他说的是哪一件）\n${lines.join("\n")}`,
    );
  }

  return parts.join("\n\n");
}

/**
 * 哪些旧对话该被蒸掉：已经滑出原文窗口、且还没被蒸过的部分。
 * 只蒸"不会再进 prompt"的，避免把还要用原文的部分提前压扁。
 */
export function pendingTurns(history: Turn[], memory: SessionMemory): Turn[] {
  const cutoff = Math.max(0, history.length - RECENT_WITH_MEMORY);
  const from = Math.min(memory.summaryUpTo, cutoff);
  return history.slice(from, cutoff);
}

/** 攒够了没有 */
export function shouldDistill(history: Turn[], memory: SessionMemory): boolean {
  return pendingTurns(history, memory).length >= DISTILL_BATCH;
}

/** 截断到上限，尽量切在句号上，别把话切一半 */
export function clampSummary(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= SUMMARY_MAX_CHARS) return clean;

  const head = clean.slice(0, SUMMARY_MAX_CHARS);
  const cut = Math.max(head.lastIndexOf("。"), head.lastIndexOf("；"), head.lastIndexOf("！"));
  return cut > SUMMARY_MAX_CHARS * 0.6 ? head.slice(0, cut + 1) : `${head}…`;
}
