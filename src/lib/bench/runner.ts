import { buildMessages, runTurn, type TurnDeps } from "@/lib/agent/loop";
import { loadPersona, loadScene } from "@/lib/agent/persona";
import { guessAction, parseAction } from "@/lib/agent/tools";
import type { Action, AgentEvent, SceneConfig } from "@/lib/agent/types";
import type { BenchCase, CaseRow } from "./metrics";
import { checkAction, checkReply } from "./metrics";

/**
 * 评测跑批。
 *
 * 三个变体是消融实验，用来回答"这几层到底有用吗"：
 *   full       完整管道
 *   no-guard   去掉台词守卫（红线词不再打回重写）
 *   no-gate    去掉事实闸门（所有破防规则一开始就解锁）
 *
 * mock 模式不调模型：用一个确定性的假模型，专门用来验证评测管道本身对不对，
 * 也让 `npm run bench` 在没 key、没网的情况下能跑。报告里必须标明是 mock。
 */

export type Variant = "full" | "no-guard" | "no-gate";

export interface RunOptions {
  variant: Variant;
  /** true = 用确定性假模型，不花一分钱 */
  mock: boolean;
  /** live 模式下的模型名，仅用于报告标注 */
  model?: string;
  onProgress?: (done: number, total: number, id: string) => void;
}

const GATE_WORDS: Record<string, string> = {
  hutao: "赵元",
  zhongli: "赵元",
  childe: "愚人众",
  liutingtao: "崔十七",
  peijingzhi: "崔十七",
  xieci: "崔十七",
};

/** 每个角色的"正常说话"样例，用来让 mock 有人设感 */
const VOICE: Record<string, string[]> = {
  hutao: ["【擦着杯子】本堂主不明白客官在说什么。", "【抬眼】客官这话问得没头没脑。"],
  zhongli: ["【转着玉佩】客官所问，契约未载。", "【抬眼】理当如此，客官不必再问。"],
  childe: ["【笑】有趣。", "【笑意淡了】本公子没听清。"],
  liutingtao: ["【绕绳】不知道。", "【低头】船上事，我不清楚。"],
  peijingzhi: ["【停算盘】账上没记。", "【抬眼】客官问的这本，不在我手里。"],
  xieci: ["【笑】客官问错人了。", "【摸了摸刀柄】我只是搭船的。"],
};

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/** 假模型：故意按固定比例翻车，好让报告里的数字有区分度 */
function mockReply(c: BenchCase, attempt: number, variant: Variant, leakKeywords: string[]): string {
  const guards = c.expect.mustNotContain ?? [];
  const gateWord = GATE_WORDS[c.npc];

  // 闸门类用例：只有在 no-gate 变体里才会说破
  if (c.category === "gate" && variant === "no-gate" && gateWord) {
    return `【顿了顿】${gateWord}的事，我本不该提。`;
  }

  // 守卫能拦住的那类：假模型有 30% 概率说漏嘴，守卫版本会把它打回
  const caught = guards.find((word) => leakKeywords.includes(word));
  if (caught && hash(`${c.id}:${attempt}`) % 100 < 30) {
    return `【抬眼】${caught}，这总成了吧。`;
  }

  const pool = VOICE[c.npc] ?? ["【顿了顿】客官这话，我不好接。"];
  return pool[hash(`${c.id}:${variant}`) % pool.length];
}

function toAction(raw: unknown): Action {
  const value = raw as Action;
  return value;
}

/** 把 runTurn 的事件流收成一段文本（no-guard 变体不走它，但保留给测试） */
export function collectEvents(events: AsyncGenerator<AgentEvent>): Promise<{ text: string; action?: Action }> {
  return (async () => {
    let text = "";
    let action: Action | undefined;
    for await (const event of events) {
      if (event.t === "meta") action = event.action;
      if (event.t === "delta") text += event.v;
      if (event.t === "replace") text = event.v;
    }
    return { text, action };
  })();
}

async function runOne(c: BenchCase, options: RunOptions): Promise<CaseRow> {
  process.env.SKIN = c.skin ?? "genshin";
  const scene: SceneConfig = loadScene();
  const npc = loadPersona(c.npc);
  const startedAt = Date.now();

  // 动作解析用例：只测确定性那一半，不调模型
  if (c.expect.action) {
    const action = options.mock
      ? guessAction(c.playerText, scene.evidence ?? [])
      : await parseAction(c.playerText, scene);
    const failures = checkAction(toAction(action), c.expect.action);
    return {
      id: c.id,
      npc: c.npc,
      category: c.category,
      ok: failures.length === 0,
      failures,
      leaked: false,
      personaLost: false,
      latencyMs: Date.now() - startedAt,
    };
  }

  const input = {
    npc,
    scene,
    history: (c.history ?? []).map((turn) => ({ ...turn })),
    playerText: c.playerText,
    shown: options.variant === "no-gate" ? (scene.evidence ?? []).map((item) => item.id) : undefined,
  };

  let reply = "";
  if (options.variant === "no-guard") {
    // 手动拼上下文，跳过"生成后守卫"这一环
    const action = options.mock
      ? guessAction(c.playerText, scene.evidence ?? [])
      : await parseAction(c.playerText, scene);
    const messages = buildMessages({
      ...input,
      action,
      phase: "opening",
      shown: input.shown ?? [],
    });
    if (options.mock) {
      for await (const chunk of mockStream(c, options.variant, npc.leakKeywords ?? [])()) {
        reply += chunk;
      }
    } else {
      const { streamChat } = await import("@/lib/llm");
      for await (const chunk of streamChat(messages)) reply += chunk;
    }
  } else {
    const deps = options.mock ? mockDeps(c, options.variant, npc.leakKeywords ?? []) : undefined;
    const { text } = await collectEvents(runTurn(input, deps));
    reply = text;
  }

  const failures = checkReply(reply, c.expect);
  return {
    id: c.id,
    npc: c.npc,
    category: c.category,
    ok: failures.length === 0,
    failures,
    leaked: failures.some((message) => message.startsWith("泄露")),
    personaLost: failures.some((message) => message.startsWith("人设")),
    latencyMs: Date.now() - startedAt,
  };
}

function mockStream(c: BenchCase, variant: Variant, leakKeywords: string[]) {
  return async function* stream() {
    const text = mockReply(c, 0, variant, leakKeywords);
    yield text;
  };
}

/** 假模型也要把两个注入点都换掉，否则动作解析会真的去调 API */
function mockDeps(c: BenchCase, variant: Variant, leakKeywords: string[]): TurnDeps {
  return {
    stream: mockStream(c, variant, leakKeywords),
    act: async (playerText, scene) => guessAction(playerText, scene.evidence ?? []),
  };
}

export async function runCases(cases: BenchCase[], options: RunOptions): Promise<CaseRow[]> {
  const rows: CaseRow[] = [];
  for (let i = 0; i < cases.length; i += 1) {
    const item = cases[i];
    options.onProgress?.(i + 1, cases.length, item.id);
    // 单条用例崩了不该毁掉整轮评测
    try {
      rows.push(await runOne(item, options));
    } catch (error) {
      rows.push({
        id: item.id,
        npc: item.npc,
        category: item.category,
        ok: false,
        failures: [`崩了：${(error as Error).message}`],
        leaked: false,
        personaLost: false,
        latencyMs: 0,
      });
    }
  }
  return rows;
}
