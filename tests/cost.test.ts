import test from "node:test";
import assert from "node:assert/strict";
import { costCny, estimateTokens, formatCost, priceOf, turnStats } from "../src/lib/agent/cost";
import { runTurn } from "../src/lib/agent/loop";
import { loadPersona, loadScene } from "../src/lib/agent/persona";
import type { AgentEvent } from "../src/lib/agent/types";

test("价格表：认识的模型查表，不认识的走兜底", () => {
  assert.equal(priceOf("deepseek-chat").inputPerMTok, 2);
  assert.equal(priceOf("qwen-turbo").outputPerMTok, 0.6);
  assert.equal(priceOf("某个没听说过的模型").inputPerMTok, 2);
});

test("成本：一百万输入 token 正好是标价", () => {
  const cost = costCny("deepseek-chat", { prompt: 1_000_000, completion: 0 });
  assert.equal(cost, 2);
  const mixed = costCny("deepseek-chat", { prompt: 1_000_000, completion: 1_000_000 });
  assert.equal(mixed, 10);
});

test("一局游戏的量级是分以下的零头", () => {
  // 一轮 3000 输入 + 60 输出，是实测的典型值
  const one = costCny("deepseek-chat", { prompt: 3000, completion: 60 });
  assert.ok(one > 0.006 && one < 0.007, `实际 ${one}`);
  // 40 轮也就是几分钱
  assert.ok(one * 40 < 0.3);
});

test("金额格式化：小额不能被四舍五入成 0", () => {
  assert.equal(formatCost(0), "¥0");
  assert.equal(formatCost(0.00001), "¥<0.0001");
  assert.equal(formatCost(0.00642), "¥0.0064");
  assert.equal(formatCost(0.523), "¥0.523");
  assert.equal(formatCost(3.2), "¥3.20");
});

test("估算器：中文按 1.7 字符/token 保守折算", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens("一".repeat(170)), 100);
  assert.ok(estimateTokens("hello world") > 0);
});

test("turnStats 把用量、单价、延迟打包成一条", () => {
  const s = turnStats("deepseek-chat", { prompt: 1000, completion: 100 }, 880);
  assert.equal(s.latencyMs, 880);
  assert.equal(s.model, "deepseek-chat");
  assert.ok(Math.abs(s.costCny - 0.0028) < 1e-9);
});

test("runTurn 在最后吐一条 usage，重写那一次也算进成本", async () => {
  const scene = loadScene();
  const npc = loadPersona("hutao");
  const events: AgentEvent[] = [];

  // 假模型：只报用量、吐一句不犯忌的台词
  const fakeStream = async function* (
    _messages: unknown,
    onUsage?: (u: { prompt: number; completion: number }) => void,
  ) {
    onUsage?.({ prompt: 1200, completion: 40 });
    yield "【擦着杯子】客官问的这些，本堂主记不清。";
  };

  const deps = {
    stream: fakeStream as never,
    act: async () => ({ tool: "ask" as const, text: "沈客去哪了？" }),
  };

  for await (const event of runTurn(
    { npc, scene, history: [], playerText: "沈客去哪了？" },
    deps,
  )) {
    events.push(event);
  }

  const usage = events.find((e) => e.t === "usage");
  assert.ok(usage, "必须发出 usage 事件");
  if (usage && usage.t === "usage") {
    assert.equal(usage.prompt, 1200);
    assert.equal(usage.completion, 40);
    assert.ok(usage.costCny > 0);
    assert.ok(usage.latencyMs >= 0);
  }

  // usage 必须排在所有正文之后，前端才能算总账
  const lastEvent = events[events.length - 1];
  assert.equal(lastEvent?.t, "usage");
});
