/**
 * 成本与用量。
 *
 * 为什么单独一个模块：面试官问"你这东西跑一局多少钱"，
 * 答案必须是一个能当场算出来的数字，而不是"大概几分钱"。
 * 所以 token 用量从流式响应里抠出来，价格从表里查，一分钱也算得清。
 */

export interface Usage {
  prompt: number;
  completion: number;
}

export interface Price {
  /** 每百万输入 token 的价格（元） */
  inputPerMTok: number;
  /** 每百万输出 token 的价格（元） */
  outputPerMTok: number;
}

/**
 * 价格表，单位：元 / 百万 token。
 * 数值取自各厂商公开定价，按下限（不含缓存命中折扣）估：
 * 真实账单只会比它低，不会比它高 —— 简历上的数字宁可保守。
 */
export const PRICES: Record<string, Price> = {
  "deepseek-chat": { inputPerMTok: 2, outputPerMTok: 8 },
  "deepseek-reasoner": { inputPerMTok: 4, outputPerMTok: 16 },
  "qwen-plus": { inputPerMTok: 0.8, outputPerMTok: 2 },
  "qwen-turbo": { inputPerMTok: 0.3, outputPerMTok: 0.6 },
};

const FALLBACK: Price = { inputPerMTok: 2, outputPerMTok: 8 };

export function priceOf(model: string): Price {
  return PRICES[model] ?? FALLBACK;
}

/** 一次调用折合多少钱（元）。 */
export function costCny(model: string, usage: Usage): number {
  const p = priceOf(model);
  return (usage.prompt * p.inputPerMTok + usage.completion * p.outputPerMTok) / 1_000_000;
}

/**
 * 没有 usage 字段时的兜底估算。
 * 中文约 1 token ≈ 1.5 个汉字，英文约 1 token ≈ 4 个字符 —— 取中间值 1.7 偏保守。
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 1.7);
}

/** 金额格式化：小于 0.1 分也显示，别写成 0.00 骗人。 */
export function formatCost(cny: number): string {
  if (cny <= 0) return "¥0";
  if (cny < 0.0001) return "¥<0.0001";
  if (cny < 0.01) return `¥${cny.toFixed(4)}`;
  if (cny < 1) return `¥${cny.toFixed(3)}`;
  return `¥${cny.toFixed(2)}`;
}

export interface TurnStats extends Usage {
  model: string;
  costCny: number;
  /** 从玩家按下回车到最后一个字到达的毫秒数 */
  latencyMs: number;
}

export function turnStats(model: string, usage: Usage, latencyMs: number): TurnStats {
  return { ...usage, model, costCny: costCny(model, usage), latencyMs };
}
