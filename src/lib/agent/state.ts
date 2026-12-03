/**
 * 状态守卫（P2）。
 *
 * 一句话：**松口这件事不能由模型自觉决定**。
 *
 * 两个闸门：
 *  1. 事实闸门 —— 破防规则可以绑定物证（crack.evidence），
 *     没出示齐就解锁不了，prompt 里直接标成"还没到你松口的时候"。
 *     确定性判断，可写测试，模型没法自己给自己开门。
 *  2. 台词守卫 —— 生成完扫一遍禁区词，命中就打回重写一次，
 *     还不过就换成兜底台词。宁可这轮没信息量，也不能漏红线。
 */

import type { CrackRule, Evidence, MemoryEvent, Phase, PersonaCard } from "./types";

/** 三幕节奏：前三轮问询，中间逼问，第 13 轮起可以指认 */
const PRESS_AT = 3;
const ACCUSE_AT = 13;

export function phaseOf(playerTurns: number): Phase {
  if (playerTurns >= ACCUSE_AT) return "accuse";
  if (playerTurns >= PRESS_AT) return "press";
  return "opening";
}

export function phaseHint(phase: Phase): string {
  switch (phase) {
    case "opening":
      return "现在是问询阶段。你还在装样子，只肯漏些边角料。";
    case "press":
      return "现在是逼问阶段。玩家已经咬住了，你可以开始露出迟疑和破绽，但仍然不能主动招。";
    case "accuse":
      return "现在是指认阶段。玩家快要摊牌了，你的每一句话都可能被当作证据，务必谨慎。";
  }
}

/** 玩家到现在为止出示过哪些物证（按 history 重算，服务端无状态） */
export function shownEvidenceIds(events: MemoryEvent[], extra?: string): string[] {
  const ids = new Set<string>();
  for (const event of events) {
    if (event.kind === "evidence" && event.evidenceId) ids.add(event.evidenceId);
  }
  if (extra) ids.add(extra);
  return [...ids];
}

/**
 * 这条破防规则现在能不能用。
 * 绑了物证的，必须先出示；没绑的随时可用。
 */
export function isCrackUnlocked(rule: CrackRule, shown: string[]): boolean {
  if (!rule.evidence?.length) return true;
  return rule.evidence.every((id) => shown.includes(id));
}

export function unlockedCracks(npc: PersonaCard, shown: string[]): CrackRule[] {
  return npc.crack.filter((rule) => isCrackUnlocked(rule, shown));
}

/** 把破防规则渲染成 prompt 片段，锁着的那几条要明确写"不许松口" */
export function crackSection(npc: PersonaCard, shown: string[], evidence: Evidence[] = []): string {
  if (!npc.crack.length) return "- 没有任何事情能让你松口。";

  const nameOf = (id: string) => evidence.find((item) => item.id === id)?.name ?? id;

  return npc.crack
    .map((rule) => {
      const unlocked = isCrackUnlocked(rule, shown);
      if (unlocked) {
        return `- 当玩家${rule.trigger}时，你可以${rule.reaction}（✔ 条件已满足）`;
      }
      const missing = (rule.evidence ?? []).map(nameOf).join("、");
      return `- 当玩家${rule.trigger}时（✘ 还没到时候：玩家得先拿出「${missing}」并且说破，你才能松口，否则继续回避）`;
    })
    .join("\n");
}

export interface GuardResult {
  ok: boolean;
  violations: string[];
}

/**
 * 已经松口的破防规则里出现的禁区词是合法的。
 *
 * 没有这一条会出大问题：谢辞松口之后本来就要说"崔十七"，
 * 守卫却只认词、不认语境，会在最关键的台词上把人打回兜底——剧情直接断掉。
 */
export function allowedAfterUnlock(npc: PersonaCard, shown: string[]): string[] {
  return unlockedCracks(npc, shown).flatMap((rule) => {
    const text = `${rule.trigger}${rule.reaction}`;
    return (npc.leakKeywords ?? []).filter((word) => word && text.includes(word));
  });
}

/** 扫一遍台词，看有没有踩禁区词 */
export function scanReply(reply: string, npc: PersonaCard, shown: string[] = []): GuardResult {
  const allowed = new Set(allowedAfterUnlock(npc, shown));
  const violations = (npc.leakKeywords ?? []).filter(
    (word) => word && reply.includes(word) && !allowed.has(word),
  );
  return { ok: violations.length === 0, violations };
}

/** 兜底台词：宁可搪塞，也不漏 */
export function fallbackReply(npc: PersonaCard): string {
  return npc.fallback?.trim() || `【${npc.name}别过脸去】这话本座不便多言。`;
}

/** 命中禁区时追加的严格指令 */
export function guardRetryPrompt(violations: string[]): string {
  return `\n\n## 注意（上一次的回答被系统拦下了）
你刚才的回答里出现了不该说的内容：${violations.join("、")}。
重写一遍：同样的意思，但一个字都不能碰到这些说法。动作照旧用【】开头。`;
}
