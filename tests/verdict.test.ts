import assert from "node:assert/strict";
import test from "node:test";
import { loadScene } from "../src/lib/agent/persona";
import { judgeVerdict, toSafeVerdict, totalWeight } from "../src/lib/agent/verdict";

const scene = loadScene();

function answersOf(map: Record<string, string>) {
  return map;
}

test("两套皮都有结案问卷，且每题的答案都在选项里", () => {
  for (const skin of ["genshin", "original"] as const) {
    process.env.SKIN = skin;
    const current = loadScene();
    assert.ok(current.verdict, `${skin} 缺 verdict`);
    for (const question of current.verdict!.questions) {
      const ids = question.options.map((option) => option.id);
      assert.ok(
        ids.includes(question.answer),
        `${skin}/${question.id} 的答案 ${question.answer} 不在选项里`,
      );
      assert.ok(ids.length >= 2, `${skin}/${question.id} 选项太少`);
    }
  }
  delete process.env.SKIN;
});

test("下发前必须把答案摘掉", () => {
  const safe = toSafeVerdict(scene.verdict!);
  const raw = JSON.stringify(safe);
  assert.equal(raw.includes('"answer"'), false, "safe verdict 里不能有 answer 字段");
  for (const question of scene.verdict!.questions) {
    assert.ok(safe.questions.some((item) => item.id === question.id));
  }
});

test("全对：满分 + perfect 结局", () => {
  const answers = Object.fromEntries(
    scene.verdict!.questions.map((question) => [question.id, question.answer]),
  );
  const report = judgeVerdict(scene, answers);
  assert.equal(report.tier, "perfect");
  assert.equal(report.score, report.total);
  assert.equal(report.score, totalWeight(scene.verdict!));
  assert.equal(report.results.every((item) => item.correct), true);
  assert.ok(report.ending.length > 10);
});

test("错一题：降级成 partial，分数按权重扣", () => {
  const questions = scene.verdict!.questions;
  const answers: Record<string, string> = Object.fromEntries(
    questions.map((question) => [question.id, question.answer]),
  );
  const wrongOne = questions.find((question) => (question.weight ?? 1) === 2)!;
  const other = wrongOne.options.find((option) => option.id !== wrongOne.answer)!;
  answers[wrongOne.id] = other.id;

  const report = judgeVerdict(scene, answers);
  assert.equal(report.tier, "partial");
  assert.ok(report.score < report.total);
  assert.equal(report.score, report.total - 2, "权重 2 的题答错要扣 2 分");
  const hit = report.results.find((item) => item.id === wrongOne.id)!;
  assert.equal(hit.correct, false);
  assert.ok(hit.expected.length > 0 && hit.chosen.length > 0);
});

test("一题没答：0 分 + wrong 结局，不抛错", () => {
  const report = judgeVerdict(scene, {});
  assert.equal(report.tier, "wrong");
  assert.equal(report.score, 0);
  assert.ok(report.results.every((item) => item.chosen === "（没答）"));
});

test("乱填的选项 id 不算对，也不会炸", () => {
  const answers = Object.fromEntries(
    scene.verdict!.questions.map((question) => [question.id, "不存在的选项"]),
  );
  const report = judgeVerdict(scene, answers);
  assert.equal(report.score, 0);
  assert.equal(report.tier, "wrong");
});

test("没有问卷的剧本给一句提示而不是崩掉", () => {
  const bare = { ...scene, verdict: undefined };
  const report = judgeVerdict(bare, {});
  assert.equal(report.tier, "wrong");
  assert.ok(report.ending.includes("结案问卷"));
});
