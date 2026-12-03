/**
 * 结案判定（P3）。
 *
 * 这一层 **不用模型**，理由和守卫一样：终局结论必须是可复现的。
 * 面试官问"你怎么保证玩家真的破案了"，答案是"答案在 yaml 里，
 * 判分是纯函数，还有单测——不是问一句'他答对了吗'让模型判断"。
 */

import type {
  JudgeReport,
  SafeVerdict,
  SceneConfig,
  VerdictConfig,
  VerdictResult,
} from "./types";

/** 去掉答案，剩下能安全发给前端的那部分 */
export function toSafeVerdict(verdict: VerdictConfig): SafeVerdict {
  return {
    intro: verdict.intro,
    endings: verdict.endings,
    questions: verdict.questions.map(({ id, prompt, options, weight }) => ({
      id,
      prompt,
      options,
      weight,
    })),
  };
}

/** 总权重 */
export function totalWeight(verdict: VerdictConfig): number {
  return verdict.questions.reduce((sum, question) => sum + (question.weight ?? 1), 0);
}

function labelOf(options: { id: string; label: string }[], id: string): string {
  return options.find((option) => option.id === id)?.label ?? id;
}

/**
 * 判分。
 * answers 里缺题、多题、乱填，都不抛错——按没答对处理。
 */
export function judgeVerdict(scene: SceneConfig, answers: Record<string, string>): JudgeReport {
  const verdict = scene.verdict;
  if (!verdict) {
    return {
      score: 0,
      total: 0,
      tier: "wrong",
      results: [],
      ending: "这个剧本还没有结案问卷。",
    };
  }

  let score = 0;
  let hitCount = 0;

  const results: VerdictResult[] = verdict.questions.map((question) => {
    const chosen = answers[question.id] ?? "";
    const correct = chosen === question.answer;
    if (correct) {
      score += question.weight ?? 1;
      hitCount += 1;
    }
    return {
      id: question.id,
      prompt: question.prompt,
      chosen: chosen ? labelOf(question.options, chosen) : "（没答）",
      expected: labelOf(question.options, question.answer),
      correct,
    };
  });

  const tier: JudgeReport["tier"] =
    hitCount === verdict.questions.length
      ? "perfect"
      : hitCount === 0
        ? "wrong"
        : "partial";

  return {
    score,
    total: totalWeight(verdict),
    tier,
    results,
    ending: verdict.endings[tier].trim(),
  };
}
