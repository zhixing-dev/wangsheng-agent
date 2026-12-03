/**
 * 情节摘要（滚动蒸）。
 *
 * 只做一件事：把「马上要滑出原文窗口的旧对话」压成几行事实。
 * 增量式：喂进上一次的摘要 + 这批新对话，输出合并后的新摘要。
 *
 * 两个约束：
 *  - 只让它看对话原文（原文里从来没有 truth），所以摘要不可能泄真相
 *  - 模型挂了要有确定性兜底，不能让一整局对话因为摘要失败而丢掉
 */

import type { ChatMessage } from "../llm";
import { complete } from "../llm";
import { clampSummary } from "./memory";
import type { Turn } from "./types";

export interface DistillDeps {
  complete: (messages: ChatMessage[]) => Promise<string>;
}

export const defaultDistillDeps: DistillDeps = {
  complete: (messages) => complete(messages, { temperature: 0.2, maxTokens: 260 }),
};

export function buildDistillPrompt(prevSummary: string, turns: Turn[]): ChatMessage[] {
  const dialogue = turns
    .map((turn) => `${turn.role === "player" ? "玩家" : "对方"}：${turn.text}`)
    .join("\n");

  const previous = prevSummary.trim()
    ? `\n## 已有的前情摘要（保留仍然有效的部分，合并进去）\n${prevSummary.trim()}\n`
    : "";

  return [
    {
      role: "system",
      content: `你在帮一个侦探游戏的 NPC 演员整理记忆。把下面的对话压成事实摘要。

要求：
1. 最多 4 句话，总字数不超过 200 字。
2. 第三人称，只写已经发生的事：玩家问过什么、对方承认了什么、回避了什么、玩家提到了什么物件。
3. 不写猜测、不写心理活动、不写"玩家可能想"。
4. 只输出摘要正文，不要标题、不要前缀。`,
    },
    {
      role: "user",
      content: `${previous}
## 新发生的对话
${dialogue}`.trim(),
    },
  ];
}

/** 模型失败时的兜底：确定性拼接，宁可粗糙也不能丢 */
export function fallbackSummary(prevSummary: string, turns: Turn[]): string {
  const asks = turns
    .filter((turn) => turn.role === "player")
    .map((turn) => `「${turn.text.replace(/\s+/g, " ").slice(0, 16)}」`);

  const tail = asks.slice(-4).join("、");
  const merged = [prevSummary.trim(), tail ? `玩家后来又问过${tail}` : ""]
    .filter(Boolean)
    .join("；");

  return clampSummary(merged);
}

export async function distill(
  prevSummary: string,
  turns: Turn[],
  deps: DistillDeps = defaultDistillDeps,
): Promise<string> {
  if (!turns.length) return prevSummary.trim();

  try {
    const text = await deps.complete(buildDistillPrompt(prevSummary, turns));
    const out = clampSummary(text);
    return out || fallbackSummary(prevSummary, turns);
  } catch {
    return fallbackSummary(prevSummary, turns);
  }
}
