/**
 * Agent 的核心数据结构。
 *
 * 设计原则：
 *  - PersonaCard / SceneConfig 都是"策划可写"的纯数据，不掺任何代码逻辑
 *  - SceneConfig.truth 是上帝视角，永远不能进入任何 prompt
 */

export interface CrackRule {
  /** 触发条件，用自然语言描述，便于 LLM 判断 */
  trigger: string;
  /** 被戳穿后的反应 */
  reaction: string;
  /**
   * 事实闸门：必须先出示这些物证（evidence id），这条破防才解锁。
   * 不写则视为"光靠嘴就能问出来"。
   */
  evidence?: string[];
}

export interface PersonaCard {
  id: string;
  name: string;
  /** 在场景里的身份，例如"往生堂第七十七代堂主，客栈店长" */
  role: string;
  /** 头像图片路径，放 public/avatars/ 下。留空则显示首字印章 */
  avatar?: string;
  /** 人设正文 */
  persona: string;
  /** 角色想要的东西，不直接说出口 */
  goal: string[];
  /** 角色私下知道的事实 */
  knows: string[];
  /** 红线：无论如何都不能承认/说出 */
  taboos: string[];
  /** 角色会主动说的假话 */
  lies: string[];
  /** 不说谎、但用来挡话的口头禅 */
  evade?: string[];
  /** 破防规则 */
  crack: CrackRule[];
  /** 该角色偏好/可用的工具 id */
  tools: string[];
  /**
   * 禁区词：回复里出现这些字眼就判定为"漏了不该说的话"，
   * 守卫会打回重写。写的是绝对不该出口的说法，不是普通人名。
   */
  leakKeywords?: string[];
  /** 重写也救不回来时的兜底台词 */
  fallback?: string;
}

/** 物证。P2 会变成真正的工具调用，P1 先用关键词识别玩家有没有提到它 */
export interface Evidence {
  id: string;
  /** 展示名，例如"半封信" */
  name: string;
  /** 玩家可能怎么称呼它，命中任意一个就算提到了 */
  aliases: string[];
}

/** 结案问卷的一个选项 */
export interface VerdictOption {
  id: string;
  label: string;
}

/** 结案问卷的一道题。answer 是上帝视角的答案，永远不下发到前端 */
export interface VerdictQuestion {
  id: string;
  prompt: string;
  options: VerdictOption[];
  answer: string;
  /** 权重，默认 1；主线问题给 2 */
  weight?: number;
}

export interface VerdictConfig {
  intro?: string;
  questions: VerdictQuestion[];
  endings: {
    perfect: string;
    partial: string;
    wrong: string;
  };
}

/** 下发给前端的问卷：把 answer 摘掉 */
export type SafeVerdict = Omit<VerdictConfig, "questions"> & {
  questions: Omit<VerdictQuestion, "answer">[];
};

/** 单题判分结果 */
export interface VerdictResult {
  id: string;
  prompt: string;
  chosen: string;
  expected: string;
  correct: boolean;
}

export interface JudgeReport {
  score: number;
  total: number;
  tier: "perfect" | "partial" | "wrong";
  results: VerdictResult[];
  ending: string;
}

export interface SceneConfig {
  id: string;
  title: string;
  logline: string;
  /** 场景设定，会进 prompt */
  setting: string;
  /** 开场提示语，显示在空对话区中央。可省略 */
  hint?: string;
  /** 页脚声明，例如同人创作声明。可省略 */
  notice?: string;
  /** 场景里的物证表。可省略 */
  evidence?: Evidence[];
  /** 上帝视角真相，绝不进 prompt */
  truth: string;
  /** 通关条件，评测用 */
  winCondition: string;
  /** 结案问卷：确定性的终局判定，不经过模型 */
  verdict?: VerdictConfig;
  /** 参与的角色 id */
  npcs: string[];
}

export type Speaker = "player" | "npc";

export interface Turn {
  role: Speaker;
  text: string;
  /** 毫秒时间戳，P1 记忆模块会用到 */
  at?: number;
}

export interface TurnInput {
  npc: PersonaCard;
  scene: SceneConfig;
  history: Turn[];
  playerText: string;
  /** 旧对话蒸出来的摘要，没有就是空 */
  summary?: string;
  /** 这一局里玩家已经做过的事（由 memory.ts 确定性提取，不花 token） */
  events?: MemoryEvent[];
  /** 由 tools.ts 解析出的本轮动作 */
  action?: Action;
  /** 三幕节奏，由 state.ts 按轮次算 */
  phase?: Phase;
  /** 已经出示过的物证 id，事实闸门用 */
  shown?: string[];
  /** 守卫命中后重写时带上的问题词 */
  guard?: string[];
}

/** 一条被 NPC 记住的"玩家做过的事"。确定性提取，不经过模型 */
export interface MemoryEvent {
  /** 发生在第几轮（从 0 开始，按玩家发言计数） */
  turn: number;
  kind: "evidence";
  /** 例如：提到了「半封信」 */
  text: string;
  /** 命中的物证 id，事实闸门靠它判断"到底拿没拿出来" */
  evidenceId?: string;
}

/** 一局对话的记忆。前端持有、随请求回传，服务端保持无状态 */
export interface SessionMemory {
  /** 已经蒸掉的旧对话摘要 */
  summary: string;
  /** 摘要覆盖到第几条历史（不含），用于增量蒸 */
  summaryUpTo: number;
}

export const EMPTY_MEMORY: SessionMemory = { summary: "", summaryUpTo: 0 };

/** 三幕节奏：问询 → 逼问 → 指认 */
export type Phase = "opening" | "press" | "accuse";

/**
 * 玩家这一轮做了什么。
 * 由 tools.ts 解析玩家原话得到 —— 这就是这个项目里的"工具调用"：
 * 玩家不是在聊天，是在对场景执行动作。
 */
export type Action =
  | { tool: "ask"; text: string }
  | { tool: "show_evidence"; text: string; evidenceId: string; evidenceName: string }
  | { tool: "accuse"; text: string; target: string };

/** 发给前端的流式事件（NDJSON，一行一个） */
export type AgentEvent =
  | { t: "meta"; action: Action; phase: Phase; unlocked: number }
  | { t: "delta"; v: string }
  | { t: "replace"; v: string }
  | { t: "usage"; prompt: number; completion: number; costCny: number; latencyMs: number }
  | { t: "error"; v: string };
