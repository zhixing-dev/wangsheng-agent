/**
 * 工具调用层（P2）。
 *
 * 这个项目里的"工具"不是让 NPC 去查天气，而是**玩家对场景执行的动作**：
 * 提问（ask）／出示物证（show_evidence）／指认（accuse）。
 *
 * 为什么不用模型原生 function calling：
 *  - 原生 tool_calls 在流式下要先读完一轮才能拿到参数，等于多一次往返
 *  - 而且它对"玩家拿出湿泥"这种含混表达并不比一句 JSON 指令更准
 * 所以这里用一次低温度、短输出的结构化调用拿动作，**失败就退回确定性启发式**。
 * 关键原则：动作解析错了会毁掉整个推理链，所以必须永远有兜底。
 */

import type { ChatMessage } from "../llm";
import { complete } from "../llm";
import type { Action, Evidence, SceneConfig } from "./types";

export interface ParseDeps {
  complete: (messages: ChatMessage[]) => Promise<string>;
}

export const defaultParseDeps: ParseDeps = {
  complete: (messages) => complete(messages, { temperature: 0, maxTokens: 80 }),
};

/** 确定性启发式：能判就不用调模型 */
export function guessAction(playerText: string, evidence: Evidence[] = []): Action {
  const text = playerText.trim();

  const hit = evidence.find((item) => item.aliases.some((alias) => alias && text.includes(alias)));
  if (hit && /(看|拿|递|掏|给|出示|摆|放|甩|扔|拍|摊|亮|举)/.test(text)) {
    return { tool: "show_evidence", text, evidenceId: hit.id, evidenceName: hit.name };
  }

  if (/(指认|凶手|就是你|我认定|真相是|是你干的|你做的)/.test(text)) {
    return { tool: "accuse", text, target: text };
  }

  return { tool: "ask", text };
}

export function buildParsePrompt(playerText: string, scene: SceneConfig): ChatMessage[] {
  const list = (scene.evidence ?? [])
    .map((item) => `- ${item.id}：${item.name}（玩家可能会说：${item.aliases.join("、")}）`)
    .join("\n");

  return [
    {
      role: "system",
      content: `你在给一个侦探游戏解析玩家的动作。只输出一行 JSON，别的什么都不要写。

可选动作：
1. {"tool":"ask"} —— 单纯提问、套话、闲聊
2. {"tool":"show_evidence","evidenceId":"<id>"} —— 玩家把某件物证拿出来给对方看
3. {"tool":"accuse","target":"<被指认的人名>"} —— 玩家在明确指认某人

场景里存在的物证：
${list || "（这个场景没有物证，只能 ask）"}

判不准就输出 {"tool":"ask"}。`,
    },
    { role: "user", content: playerText },
  ];
}

/** 从模型输出里抠出 JSON（它很爱多写两句话） */
export function extractJson(raw: string): unknown {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** 把模型的 JSON 收成一个合法动作；任何一步不对就退回启发式 */
export function coerceAction(raw: unknown, playerText: string, scene: SceneConfig): Action {
  const text = playerText.trim();
  const evidence = scene.evidence ?? [];
  const guess = guessAction(text, evidence);

  if (!raw || typeof raw !== "object") return guess;
  const data = raw as { tool?: unknown; evidenceId?: unknown; target?: unknown };

  if (data.tool === "show_evidence") {
    const id = typeof data.evidenceId === "string" ? data.evidenceId : "";
    const item = evidence.find((entry) => entry.id === id);
    if (!item) return guess;
    return { tool: "show_evidence", text, evidenceId: item.id, evidenceName: item.name };
  }

  if (data.tool === "accuse") {
    const target = typeof data.target === "string" ? data.target.trim() : "";
    // 指认目标为空就别硬编，退回启发式
    return target ? { tool: "accuse", text, target } : guess;
  }

  if (data.tool === "ask") return { tool: "ask", text };

  return guess;
}

export async function parseAction(
  playerText: string,
  scene: SceneConfig,
  deps: ParseDeps = defaultParseDeps,
): Promise<Action> {
  try {
    const raw = await deps.complete(buildParsePrompt(playerText, scene));
    return coerceAction(extractJson(raw), playerText, scene);
  } catch {
    // 模型挂了也要能玩：退回确定性判断
    return guessAction(playerText, scene.evidence ?? []);
  }
}
