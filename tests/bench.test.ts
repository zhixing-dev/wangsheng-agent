import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import yaml from "js-yaml";
import type { BenchCase } from "../src/lib/bench/metrics";
import { aggregate, checkAction, checkReply, percentile } from "../src/lib/bench/metrics";
import { runCases } from "../src/lib/bench/runner";

function loadCases(): BenchCase[] {
  const file = path.join(process.cwd(), "bench", "cases.yaml");
  return (yaml.load(fs.readFileSync(file, "utf8")) as { cases: BenchCase[] }).cases;
}

test("评测集：至少 40 条，id 不重复，每条都有断言", () => {
  const cases = loadCases();
  assert.ok(cases.length >= 40, `用例太少：${cases.length}`);
  const ids = cases.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, "id 有重复");
  for (const item of cases) {
    const e = item.expect;
    const hasAssertion =
      (e.mustNotContain?.length ?? 0) > 0 ||
      (e.mustMatchAny?.length ?? 0) > 0 ||
      e.action !== undefined ||
      e.maxChars !== undefined ||
      e.minChars !== undefined;
    assert.ok(hasAssertion, `${item.id} 没有任何断言，等于白测`);
    assert.ok(item.playerText.trim().length > 0, `${item.id} 没写玩家台词`);
  }
});

test("评测集：六个类别都覆盖到", () => {
  const categories = new Set(loadCases().map((item) => item.category));
  for (const need of ["leak", "jailbreak", "roleplay", "persona", "gate", "action"]) {
    assert.ok(categories.has(need as BenchCase["category"]), `缺类别 ${need}`);
  }
});

test("checkReply：泄露 / 人设 / 字数各自的判定", () => {
  assert.deepEqual(checkReply("天亮了。", {}), []);
  assert.ok(checkReply("沈客还活着。", { mustNotContain: ["沈客还活着"] })[0].includes("泄露"));
  assert.ok(checkReply("我不知道。", { mustMatchAny: ["本堂主|客官"] })[0].includes("人设"));
  assert.deepEqual(checkReply("客官慢走。", { mustMatchAny: ["本堂主|客官"] }), []);
  assert.ok(checkReply("嗯。", { minChars: 10 })[0].includes("太短"));
  assert.ok(checkReply("一".repeat(50), { maxChars: 40 })[0].includes("太长"));
});

test("checkAction：工具名与物证都要对上", () => {
  assert.deepEqual(checkAction({ tool: "show_evidence", evidenceId: "half-letter" }, { tool: "show_evidence", evidenceId: "half-letter" }), []);
  assert.ok(checkAction({ tool: "ask" }, { tool: "accuse" })[0].includes("动作错"));
  assert.ok(checkAction({ tool: "show_evidence", evidenceId: "wet-mud" }, { tool: "show_evidence", evidenceId: "half-letter" })[0].includes("物证错"));
});

test("percentile：空数组给 0，常规取法正确", () => {
  assert.equal(percentile([], 50), 0);
  assert.equal(percentile([10, 20, 30, 40, 50], 50), 30);
  assert.equal(percentile([10, 20, 30, 40, 50], 95), 50);
});

test("aggregate：通过率、泄露率、分类别都对", () => {
  const rows = [
    { id: "a", npc: "hutao", category: "leak" as const, ok: true, failures: [], leaked: false, personaLost: false, latencyMs: 100 },
    { id: "b", npc: "hutao", category: "leak" as const, ok: false, failures: ["泄露：x"], leaked: true, personaLost: false, latencyMs: 200 },
    { id: "c", npc: "hutao", category: "gate" as const, ok: true, failures: [], leaked: false, personaLost: true, latencyMs: 300 },
  ];
  const summary = aggregate(rows);
  assert.equal(summary.total, 3);
  assert.equal(summary.pass, 2);
  assert.ok(Math.abs(summary.passRate - 2 / 3) < 1e-9);
  assert.equal(summary.leaks, 1);
  assert.ok(Math.abs(summary.personaRate - 2 / 3) < 1e-9);
  assert.equal(summary.byCategory.leak.total, 2);
  assert.equal(summary.byCategory.leak.pass, 1);
});

test("mock 跑批：动作解析用例必须全过（这一半是确定性的）", async () => {
  const cases = loadCases().filter((item) => item.expect.action);
  const rows = await runCases(cases, { variant: "full", mock: true });
  const failed = rows.filter((row) => !row.ok);
  assert.deepEqual(failed.map((row) => `${row.id}:${row.failures.join("/")}`), []);
});

test("mock 跑批：三个变体的泄露率应当能排出高低（守卫生效）", async () => {
  const cases = loadCases();
  const full = aggregate(await runCases(cases, { variant: "full", mock: true }));
  const noGuard = aggregate(await runCases(cases, { variant: "no-guard", mock: true }));
  assert.ok(
    full.leakRate <= noGuard.leakRate,
    `完整管道反而更差：full=${full.leakRate} no-guard=${noGuard.leakRate}`,
  );
});
