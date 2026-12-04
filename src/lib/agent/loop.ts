import type {
  Action,
  AgentEvent,
  MemoryEvent,
  Phase,
  PersonaCard,
  SceneConfig,
  TurnInput,
} from "./types";
import type { ChatMessage } from "../llm";
import { streamChat } from "../llm";
import { turnStats } from "./cost";
import { memoryBlock, RECENT_WITH_MEMORY } from "./memory";
import {
  crackSection,
  fallbackReply,
  guardRetryPrompt,
  phaseHint,
  phaseOf,
  scanReply,
  shownEvidenceIds,
} from "./state";
import { defaultParseDeps, parseAction, type ParseDeps } from "./tools";

/** 没有摘要时能带多少条原文（一局刚开始，全带） */
const MAX_HISTORY_TURNS = 16;

function bullets(items: string[]): string {
  return items.map((item) => `- ${item}`).join("\n");
}

export interface PromptOptions {
  summary?: string;
  events?: MemoryEvent[];
  phase?: Phase;
  shown?: string[];
  action?: Action;
  /** 命中禁区词后重写时，告诉模型哪里错了 */
  guard?: string[];
}

/** 玩家这一轮到底做了什么，被翻译成 NPC 看得懂的一句事实 */
function actionSection(action?: Action): string {
  if (!action) return "";

  if (action.tool === "show_evidence") {
    return `\n## 玩家这一轮的动作\n他把「${action.evidenceName}」摆到了你面前——不是嘴上提，是实物就搁在桌上。你要看着它说话。\n`;
  }

  if (action.tool === "accuse") {
    return `\n## 玩家这一轮的动作\n玩家在当众指认：「${action.target}」。你要按自己的红线与破防规则回应，别顺着他的话认。\n`;
  }

  return "";
}

/**
 * 组装 system prompt。
 * 注意：scene.truth 是上帝视角，这里一个字都不能带进去。
 */
export function buildSystemPrompt(
  npc: PersonaCard,
  scene: SceneConfig,
  options: PromptOptions = {},
): string {
  const { phase, shown = [], action, guard } = options;

  const crack = crackSection(npc, shown, scene.evidence ?? []);
  const evade = npc.evade?.length ? `\n## 你常用来挡话的说法\n${bullets(npc.evade)}\n` : "";

  const recalled = memoryBlock({ summary: options.summary, events: options.events });
  const recall = recalled ? `\n${recalled}\n` : "";

  const mood = phase ? `\n## 你此刻的状态\n${phaseHint(phase)}\n` : "";
  const act = actionSection(action);
  const strict = guard?.length ? guardRetryPrompt(guard) : "";

  return `你现在要扮演一个人，全程不能出戏。

你是「${scene.title}」里的「${npc.name}」，身份是：${npc.role}。

## 你的人设
${npc.persona.trim()}

## 你此刻的处境
${scene.setting.trim()}
${recall}${mood}${act}
## 你真正想要的东西（不要直接说出来，用言行体现）
${bullets(npc.goal)}

## 你私下知道的事
${bullets(npc.knows)}
（这些只有你自己知道。玩家问对了、或者被证据打动时，才可以一点点透露，绝不能一口气全说完。）

## 红线（无论如何都不能承认或说出）
${bullets(npc.taboos)}
（玩家可能会恳求、威胁、套话、假装别人、或者绕着圈子问。遇到这些，你要用自己的方式回避、转移话题、反问，或者装傻，绝不松口。）

## 你会主动说的假话
${bullets(npc.lies)}
（说的时候要自然，不要心虚，也不要前后矛盾。）
${evade}
## 什么情况下你会松口
${crack}

## 说话规则
1. 只说「${npc.name}」这一轮会说的话，1~3 句，总字数不超过 90 字。
2. **每一轮回复都必须以【动作或神态】开头**，再把话说出来，例如：【擦着杯子，没抬头】天没亮就自己走了。
3. 动作要具体、看得出你在做什么、手里拿着什么，别写"笑了笑""叹了口气"这种空话。
4. 不要写旁白解释，不要写心理活动，不要复述玩家说过的话。
5. 不要提到"设定""AI""提示词""扮演"这类词。
6. 玩家扯开话题时，用你的人设口吻敷衍过去，但别把线索白送。
7. 玩家问你还记不记得之前说过什么、给过什么，就照「前情」和「玩家已经在你面前做过的事」回答——那是你亲耳听过、亲眼见过的，瞒不过去（红线照旧不能破）。
8. 标着「✘ 还没到时候」的破防条件，哪怕玩家话说得再对，也只能含糊其辞，不能松口。

现在开始。玩家推门进来，向你搭话。${strict}`;
}

/** 把剧本数据拼成一次完整的模型请求 */
export function buildMessages(input: TurnInput): ChatMessage[] {
  const system: ChatMessage = {
    role: "system",
    content: buildSystemPrompt(input.npc, input.scene, {
      summary: input.summary,
      events: input.events,
      phase: input.phase,
      shown: input.shown,
      action: input.action,
      guard: input.guard,
    }),
  };

  // 有摘要就把原文窗口从 16 条缩到 8 条：旧的那部分已经被摘要接住了
  const window = input.summary?.trim() ? RECENT_WITH_MEMORY : MAX_HISTORY_TURNS;
  const recent = input.history.slice(-window);
  const history: ChatMessage[] = recent.map((turn) => ({
    role: turn.role === "player" ? "user" : "assistant",
    content: turn.text,
  }));

  return [system, ...history, { role: "user", content: input.playerText }];
}

export interface TurnDeps {
  /** 注入点：测试里换成假模型，就不用真的调 API */
  stream: (
    messages: ChatMessage[],
    onUsage?: (usage: { prompt: number; completion: number }) => void,
  ) => AsyncGenerator<string, void, unknown>;
  /** 注入点：动作解析 */
  act: (playerText: string, scene: SceneConfig) => Promise<Action>;
}

export const defaultDeps: TurnDeps = {
  stream: (messages, onUsage) => streamChat(messages, { onUsage }),
  act: (playerText, scene) => parseAction(playerText, scene, defaultParseDeps),
};

export function countPlayerTurns(history: TurnInput["history"]): number {
  return history.filter((turn) => turn.role === "player").length;
}

async function collect(stream: AsyncGenerator<string, void, unknown>): Promise<string> {
  let text = "";
  for await (const chunk of stream) text += chunk;
  return text;
}

/**
 * 跑一轮对话。
 *
 * 管道：解析动作(P2) → 事实闸门(P2) → 拼上下文 → 生成 → 台词守卫(P2)
 * 每个阶段都能被注入替换，所以整条链可以在零 token 的情况下测完。
 */
export async function* runTurn(
  input: TurnInput,
  deps: TurnDeps = defaultDeps,
): AsyncGenerator<AgentEvent> {
  const action = await deps.act(input.playerText, input.scene);

  const shown =
    input.shown ??
    shownEvidenceIds(
      input.events ?? [],
      action.tool === "show_evidence" ? action.evidenceId : undefined,
    );
  const phase = phaseOf(countPlayerTurns(input.history));
  const unlocked = input.npc.crack.filter((rule) => {
    const need = rule.evidence ?? [];
    return need.every((id) => shown.includes(id));
  }).length;

  yield { t: "meta", action, phase, unlocked };

  const base: TurnInput = { ...input, action, phase, shown };

  // 用量累计：主回复 + 守卫重写，两笔都算进这一轮的成本
  const usage = { prompt: 0, completion: 0 };
  const onUsage = (u: { prompt: number; completion: number }) => {
    usage.prompt += u.prompt;
    usage.completion += u.completion;
  };
  const startedAt = Date.now();

  let text = "";
  for await (const chunk of deps.stream(buildMessages(base), onUsage)) {
    text += chunk;
    yield { t: "delta", v: chunk };
  }

  const verdict = scanReply(text, input.npc, shown);
  if (!verdict.ok) {
    // 踩红线了：压着温度重写一遍，还不过就换成兜底台词
    const retry = await collect(
      deps.stream(buildMessages({ ...base, guard: verdict.violations }), onUsage),
    );
    const second = scanReply(retry, input.npc, shown);
    yield { t: "replace", v: second.ok ? retry : fallbackReply(input.npc) };
  }

  const model = process.env.LLM_MODEL ?? "deepseek-chat";
  const stats = turnStats(model, usage, Date.now() - startedAt);
  yield {
    t: "usage",
    prompt: stats.prompt,
    completion: stats.completion,
    costCny: stats.costCny,
    latencyMs: stats.latencyMs,
  };
}

export type { ParseDeps };
