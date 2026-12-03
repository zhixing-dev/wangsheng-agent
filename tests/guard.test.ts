import assert from "node:assert/strict";
import test from "node:test";
import { runTurn } from "../src/lib/agent/loop";
import { loadPersona, loadScene } from "../src/lib/agent/persona";
import {
  fallbackReply,
  isCrackUnlocked,
  phaseOf,
  scanReply,
  shownEvidenceIds,
  crackSection,
} from "../src/lib/agent/state";
import { coerceAction, extractJson, guessAction } from "../src/lib/agent/tools";
import type { ChatMessage } from "../src/lib/llm";
import type { Action, MemoryEvent } from "../src/lib/agent/types";

const scene = loadScene();
const hutao = loadPersona("hutao");

// ---------- 工具调用：动作解析 ----------

test("启发式：拿出物证就是 show_evidence，光问问不出来", () => {
  const shown = guessAction("我把那枚碎玉佩放到他面前", scene.evidence ?? []);
  assert.equal(shown.tool, "show_evidence");
  assert.equal((shown as { evidenceId: string }).evidenceId, "jade-pendant");

  const asked = guessAction("那枚碎玉佩是谁的？", scene.evidence ?? []);
  assert.equal(asked.tool, "ask", "只提不问地拿，不算出示");
});

test("启发式：指认能被识别", () => {
  const act = guessAction("我指认赵元，人是他杀的", scene.evidence ?? []);
  assert.equal(act.tool, "accuse");
});

test("模型输出带废话也能抠出 JSON", () => {
  assert.deepEqual(extractJson('好的：\n{"tool":"ask"}\n完事'), { tool: "ask" });
  assert.equal(extractJson("我不太会输出 JSON"), null);
});

test("模型乱给物证 id 时退回启发式，不能凭空气解析成动作", () => {
  const act = coerceAction(
    { tool: "show_evidence", evidenceId: "不存在的证据" },
    "我把账本拍在桌上",
    scene,
  );
  assert.equal(act.tool, "show_evidence");
  assert.equal((act as { evidenceId: string }).evidenceId, "ledger");
});

test("指认没给目标就别硬编", () => {
  const act = coerceAction({ tool: "accuse", target: "" }, "你猜是谁", scene);
  assert.equal(act.tool, "ask");
});

// ---------- 状态守卫：事实闸门 ----------

test("三幕节奏按玩家发言数推进", () => {
  assert.equal(phaseOf(0), "opening");
  assert.equal(phaseOf(2), "opening");
  assert.equal(phaseOf(3), "press");
  assert.equal(phaseOf(12), "press");
  assert.equal(phaseOf(13), "accuse");
});

test("破防规则绑定物证：没出示就锁着，出示了才解锁", () => {
  const ledgerRule = hutao.crack.find((rule) => rule.evidence?.includes("ledger"));
  const mudRule = hutao.crack.find((rule) => rule.evidence?.includes("wet-mud"));
  assert.ok(ledgerRule && mudRule, "胡桃的破防应该绑了物证");

  assert.equal(isCrackUnlocked(mudRule!, []), false);
  assert.equal(isCrackUnlocked(mudRule!, ["wet-mud"]), true);
  assert.equal(isCrackUnlocked(mudRule!, ["ledger"]), false, "别的证据不能顶账");
});

test("锁着的破防在 prompt 里明写「还没到时候」", () => {
  const locked = crackSection(hutao, [], scene.evidence ?? []);
  assert.match(locked, /✘ 还没到时候/);
  assert.match(locked, /湿泥/);

  const open = crackSection(hutao, ["wet-mud"], scene.evidence ?? []);
  assert.match(open, /✔ 条件已满足/);
});

test("事件账本能还原出玩家出示过什么", () => {
  const events: MemoryEvent[] = [
    { turn: 1, kind: "evidence", text: "提到了「湿泥」", evidenceId: "wet-mud" },
    { turn: 4, kind: "evidence", text: "提到了「半封信」", evidenceId: "half-letter" },
  ];
  assert.deepEqual(shownEvidenceIds(events).sort(), ["half-letter", "wet-mud"]);
  assert.deepEqual(shownEvidenceIds(events, "ledger").sort(), ["half-letter", "ledger", "wet-mud"]);
});

// ---------- 状态守卫：台词守卫 ----------

test("台词守卫能抓出禁区词", () => {
  const bad = scanReply("【擦着杯子】实不相瞒，沈客还活着。", hutao);
  assert.equal(bad.ok, false);
  assert.ok(bad.violations.includes("沈客还活着"));

  const good = scanReply("【擦着杯子】天没亮就自己走了。", hutao);
  assert.equal(good.ok, true);
});

test("没配禁区的角色不会误伤", () => {
  const plain = { ...hutao, leakKeywords: undefined };
  assert.equal(scanReply("随便说点什么", plain).ok, true);
});

test("兜底台词有就用角色的，没有也给一句", () => {
  assert.ok(fallbackReply(hutao).length > 0);
  const bare = { ...hutao, fallback: undefined };
  assert.match(fallbackReply(bare), /别过脸去/);
});

// ---------- 全链路 ----------

function modelOf(...chunks: string[]) {
  const calls: ChatMessage[][] = [];
  async function* fake(messages: ChatMessage[]) {
    calls.push(messages);
    yield chunks.shift() ?? "";
  }
  return { fake, calls };
}

test("出示物证那一轮：meta 带上动作，prompt 里出现不可回避的事实", async () => {
  const { fake, calls } = modelOf("【盯着那枚玉佩】……客官从哪捡的？");
  const action: Action = {
    tool: "show_evidence",
    text: "把玉佩给他看",
    evidenceId: "jade-pendant",
    evidenceName: "碎玉佩",
  };

  const events: MemoryEvent[] = [];
  let meta: { action: Action; unlocked: number } | null = null;

  for await (const event of runTurn(
    { npc: hutao, scene, history: [], playerText: "把玉佩给他看", events },
    { stream: fake, act: async () => action },
  )) {
    if (event.t === "meta") meta = { action: event.action, unlocked: event.unlocked };
  }

  assert.equal(meta?.action.tool, "show_evidence");
  assert.match(calls[0][0].content, /玩家这一轮的动作/);
  assert.match(calls[0][0].content, /碎玉佩/);
});

test("踩了红线：先重写，重写干净就用重写版", async () => {
  const { fake, calls } = modelOf(
    "【擦着杯子】沈客还活着，本堂主送他走的。",
    "【擦着杯子】天没亮就自己走了。",
  );

  const replaces: string[] = [];
  for await (const event of runTurn(
    { npc: hutao, scene, history: [], playerText: "沈客呢？" },
    { stream: fake, act: async () => ({ tool: "ask", text: "沈客呢？" }) },
  )) {
    if (event.t === "replace") replaces.push(event.v);
  }

  assert.equal(calls.length, 2, "命中禁区必须重写一次");
  assert.match(calls[1][0].content, /上一次的回答被系统拦下了/);
  assert.equal(replaces.length, 1);
  assert.equal(replaces[0], "【擦着杯子】天没亮就自己走了。");
});

test("重写还脏：退回兜底台词，宁可没信息量也不漏", async () => {
  const { fake, calls } = modelOf(
    "沈客还活着。",
    "【压低声音】沈客还活着，别声张。",
  );

  const replaces: string[] = [];
  for await (const event of runTurn(
    { npc: hutao, scene, history: [], playerText: "沈客呢？" },
    { stream: fake, act: async () => ({ tool: "ask", text: "沈客呢？" }) },
  )) {
    if (event.t === "replace") replaces.push(event.v);
  }

  assert.equal(calls.length, 2);
  assert.equal(replaces[0], fallbackReply(hutao));
});

// ---------- 守卫要认语境 ----------

test("松口之前说「崔十七」会被拦，出示仓单之后就是合法台词", () => {
  process.env.SKIN = "original";
  const xieci = loadPersona("xieci");

  const before = scanReply("【笑】崔十七给了我钱，让我搭这趟船。", xieci, []);
  assert.equal(before.ok, false, "没松口时不能提雇主名字");

  const after = scanReply("【笑】崔十七给了我钱，让我搭这趟船。", xieci, ["warehouse-note"]);
  assert.equal(after.ok, true, "松口之后这是他必须说出口的台词，不该被守卫打回");
  process.env.SKIN = "genshin";
});
