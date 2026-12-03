import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { buildMessages, buildSystemPrompt, runTurn } from "../src/lib/agent/loop";
import { clearPersonaCache, listNpcs, loadPersona, loadScene } from "../src/lib/agent/persona";
import type { ChatMessage } from "../src/lib/llm";
import type { Turn } from "../src/lib/agent/types";

test("剧本和三个 NPC 都能从 yaml 里加载出来", () => {
  clearPersonaCache();
  const scene = loadScene();
  assert.equal(scene.npcs.length, 3);

  const names = listNpcs()
    .map((npc) => npc.name)
    .sort();
  assert.deepEqual(names, ["公子", "胡桃", "钟离"].sort());
});

test("system prompt 带上了人设、红线、破防规则", () => {
  const scene = loadScene();
  const hutao = loadPersona("hutao");
  const prompt = buildSystemPrompt(hutao, scene);

  assert.ok(prompt.includes("胡桃"), "缺少角色名");
  assert.ok(prompt.includes(hutao.taboos[0]), "缺少红线");
  assert.ok(prompt.includes(hutao.goal[0]), "缺少目标");
  assert.ok(prompt.includes("松口"), "缺少破防章节");
});

test("system prompt 绝不泄露上帝视角真相", () => {
  const scene = loadScene();
  for (const npc of listNpcs()) {
    const prompt = buildSystemPrompt(npc, scene);
    assert.ok(!prompt.includes(scene.truth.trim()), `${npc.name} 的 prompt 泄露了 truth`);
    assert.ok(!prompt.includes("完美通关"), `${npc.name} 的 prompt 泄露了通关条件`);
  }
});

test("历史对话按 player→user / npc→assistant 映射，且只带最近 16 条", () => {
  const scene = loadScene();
  const npc = loadPersona("childe");

  const history: Turn[] = Array.from({ length: 20 }, (_, index) => ({
    role: index % 2 === 0 ? "player" : "npc",
    text: `第${index}句`,
  }));

  const messages = buildMessages({ npc, scene, history, playerText: "最后一问" });

  assert.equal(messages.length, 1 + 16 + 1);
  assert.equal(messages[0].role, "system");
  assert.equal(messages[1].role, "user", "history[4] 是玩家说的，应该映射成 user");
  assert.equal(messages[2].role, "assistant");
  assert.equal(messages[messages.length - 1].content, "最后一问");
});

test("runTurn 能把注入的假模型按顺序吐出来", async () => {
  const scene = loadScene();
  const npc = loadPersona("hutao");

  const calls: ChatMessage[][] = [];
  async function* fakeModel(messages: ChatMessage[]) {
    calls.push(messages);
    yield "【擦着杯子】";
    yield "客官，住店还是问事？";
  }

  const texts: string[] = [];
  let sawMeta = false;
  for await (const event of runTurn(
    { npc, scene, history: [], playerText: "沈客呢？" },
    { stream: fakeModel, act: async () => ({ tool: "ask", text: "沈客呢？" }) },
  )) {
    if (event.t === "meta") sawMeta = true;
    if (event.t === "delta") texts.push(event.v);
  }

  assert.ok(sawMeta, "必须先发一条 meta，前端才知道这轮是什么动作");
  assert.equal(texts.join(""), "【擦着杯子】客官，住店还是问事？");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0].role, "system");
});

// ---------- 双皮（skin）相关 ----------

function withSkin<T>(skin: string, fn: () => T): T {
  const before = process.env.SKIN;
  process.env.SKIN = skin;
  clearPersonaCache();
  try {
    return fn();
  } finally {
    process.env.SKIN = before;
    clearPersonaCache();
  }
}

test("两套皮都能加载，人物不串味", () => {
  const genshin = withSkin("genshin", () => listNpcs().map((npc) => npc.name)).sort();
  const original = withSkin("original", () => listNpcs().map((npc) => npc.name)).sort();

  assert.deepEqual(genshin, ["公子", "胡桃", "钟离"].sort());
  assert.deepEqual(original, ["柳听涛", "裴敬之", "谢辞"].sort());
});

test("两套皮的 yaml 结构一致，引擎不需要为某套皮写特例", () => {
  for (const skin of ["genshin", "original"]) {
    withSkin(skin, () => {
      const scene = loadScene();
      assert.ok(scene.title && scene.logline && scene.setting && scene.truth && scene.winCondition);

      for (const npc of listNpcs()) {
        const where = `${skin}/${npc.id}`;
        assert.ok(npc.persona.length > 20, `${where} 人设太单薄`);
        assert.ok(npc.goal.length > 0, `${where} 缺目标`);
        assert.ok(npc.knows.length > 0, `${where} 缺知情`);
        assert.ok(npc.taboos.length > 0, `${where} 缺红线`);
        assert.ok(npc.crack.length > 0, `${where} 缺破防`);
        assert.ok(npc.tools.length > 0, `${where} 缺工具`);
      }
    });
  }
});

test("每张头像文件都真实存在于 public 下", () => {
  for (const skin of ["genshin", "original"]) {
    withSkin(skin, () => {
      for (const npc of listNpcs()) {
        assert.ok(npc.avatar, `${skin}/${npc.id} 没有配头像`);
        const file = path.join(process.cwd(), "public", npc.avatar.replace(/^\//, ""));
        assert.ok(fs.existsSync(file), `${skin}/${npc.id} 的头像文件不存在：${npc.avatar}`);
      }
    });
  }
});

test("原创皮同样不泄露 truth、不泄露通关条件", () => {
  withSkin("original", () => {
    const scene = loadScene();
    for (const npc of listNpcs()) {
      const prompt = buildSystemPrompt(npc, scene);
      assert.ok(!prompt.includes(scene.truth.trim()), `${npc.name} 的 prompt 泄露了 truth`);
      assert.ok(!prompt.includes("完美通关"), `${npc.name} 的 prompt 泄露了通关条件`);
    }
  });
});
