import assert from "node:assert/strict";
import test from "node:test";
import { buildMessages, buildSystemPrompt } from "../src/lib/agent/loop";
import {
  clampSummary,
  DISTILL_BATCH,
  extractEvidenceEvents,
  memoryBlock,
  pendingTurns,
  RECENT_WITH_MEMORY,
  shouldDistill,
  SUMMARY_MAX_CHARS,
} from "../src/lib/agent/memory";
import { distill, fallbackSummary } from "../src/lib/agent/summarize";
import { loadPersona, loadScene } from "../src/lib/agent/persona";
import { EMPTY_MEMORY } from "../src/lib/agent/types";
import type { Turn } from "../src/lib/agent/types";

const scene = loadScene();
const hutao = loadPersona("hutao");

function turns(count: number): Turn[] {
  return Array.from({ length: count }, (_, index) => ({
    role: index % 2 === 0 ? "player" : "npc",
    text: `第${index}条`,
  }));
}

test("物证事件：命中别名就记账，同一件只记第一次", () => {
  const history: Turn[] = [
    { role: "player", text: "这枚碎玉佩是谁的？" },
    { role: "npc", text: "【看了眼】不知道。" },
    { role: "player", text: "那半封信呢？" },
    { role: "npc", text: "【擦杯子】" },
    { role: "player", text: "玉佩上的裂口你见过没有？" },
  ];

  const events = extractEvidenceEvents(history, scene.evidence ?? []);
  const jade = events.filter((event) => event.text.includes("碎玉佩"));
  assert.equal(jade.length, 1, "同一件物证不该重复记账");
  assert.equal(jade[0].turn, 0, "应该记在第一次提到的轮次");

  const letter = events.find((event) => event.text.includes("半封信"));
  assert.ok(letter, "半封信应该被记下来");
  assert.equal(letter?.turn, 1, "第 2 条玩家发言 → 轮次 1");
});

test("物证事件：没提到就没有账", () => {
  const history: Turn[] = [
    { role: "player", text: "沈客去哪了？" },
    { role: "npc", text: "【擦杯子】天没亮就走了。" },
  ];
  assert.deepEqual(extractEvidenceEvents(history, scene.evidence ?? []), []);
});

test("物证事件：没有证据表的剧本不会崩", () => {
  const history: Turn[] = [{ role: "player", text: "玉佩" }];
  assert.deepEqual(extractEvidenceEvents(history), []);
});

test("memoryBlock：摘要和账本都能拼出来，空的时候是空串", () => {
  assert.equal(memoryBlock({}), "");

  const block = memoryBlock({
    summary: "玩家先后问过沈客的去向。",
    events: [{ turn: 2, kind: "evidence", text: "提到了「半封信」" }],
  });

  assert.match(block, /前情/);
  assert.match(block, /玩家先后问过沈客的去向/);
  assert.match(block, /第3轮，玩家提到了「半封信」/);
});

test("记忆进 system prompt，但真相仍然进不去", () => {
  const withMemory = buildSystemPrompt(hutao, scene, {
    summary: "玩家问过天字号房的事。",
    events: [{ turn: 0, kind: "evidence", text: "提到了「湿泥」" }],
  });

  assert.match(withMemory, /玩家问过天字号房的事/);
  assert.match(withMemory, /提到了「湿泥」/);

  // 换个说法再验一遍：只有上帝视角知道的那几句，一句都不能出现
  // （注：「赵元」不算——胡桃昨夜确实见过他，那是她该知道的信息）
  for (const secret of ["冒领抚恤", "密探", "三年前"]) {
    assert.ok(!withMemory.includes(secret), `prompt 泄露了真相：${secret}`);
  }
});

test("有摘要就把原文窗口从 16 条缩到 8 条", () => {
  const history = turns(30);

  const cold = buildMessages({ npc: hutao, scene, history, playerText: "在吗" });
  // 1 条 system + 16 条历史 + 1 条当前提问
  assert.equal(cold.length, 18);

  const warm = buildMessages({
    npc: hutao,
    scene,
    history,
    playerText: "在吗",
    summary: "玩家此前反复追问账本。",
  });
  assert.equal(warm.length, 1 + RECENT_WITH_MEMORY + 1);
  assert.equal(warm[1].content, "第22条", "缩窗后应该从倒数第 8 条开始");
});

test("增量蒸：只蒸滑出窗口的那一段，且攒够一批才动手", () => {
  const history = turns(20);
  // 窗口 8 条，所以 [0, 12) 是候选
  const pending = pendingTurns(history, EMPTY_MEMORY);
  assert.equal(pending.length, 12);
  assert.equal(pending[0].text, "第0条");
  assert.equal(shouldDistill(history, EMPTY_MEMORY), true, "12 条正好够一批");

  // 只攒到 11 条时不急着蒸
  assert.equal(shouldDistill(turns(19), EMPTY_MEMORY), false);
  assert.ok(DISTILL_BATCH > RECENT_WITH_MEMORY);

  // 蒸过之后不重复蒸
  const advanced = { summary: "旧摘要", summaryUpTo: 12 };
  assert.equal(pendingTurns(history, advanced).length, 0);
  assert.equal(shouldDistill(history, advanced), false);
});

test("摘要要截断，别把上下文吃掉", () => {
  const long = "问".repeat(SUMMARY_MAX_CHARS + 200);
  const clipped = clampSummary(long);
  assert.ok(clipped.length <= SUMMARY_MAX_CHARS + 1, `实际 ${clipped.length}`);
  assert.ok(clipped.endsWith("…"));
});

test("模型挂了也要留下可用的摘要，不能让这一局记忆断档", async () => {
  const history: Turn[] = [
    { role: "player", text: "沈客去哪了？" },
    { role: "npc", text: "【擦杯子】走了。" },
    { role: "player", text: "从哪走的？" },
  ];

  const boom = {
    complete: async () => {
      throw new Error("上游 500");
    },
  };

  const summary = await distill("玩家问过沈客。", history, boom);
  assert.equal(summary, fallbackSummary("玩家问过沈客。", history));
  assert.match(summary, /玩家问过沈客/);
  assert.match(summary, /「沈客去哪了？」/);
});

test("模型正常时用模型给的摘要", async () => {
  const history: Turn[] = [{ role: "player", text: "账本呢？" }];
  const ok = { complete: async () => "玩家索要住宿账本，对方回避了。" };

  assert.equal(await distill("", history, ok), "玩家索要住宿账本，对方回避了。");
  assert.equal(await distill("旧摘要", [], ok), "旧摘要", "没有新对话就不该再调模型");
});
