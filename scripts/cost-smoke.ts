/**
 * 实测成本与延迟：跑几轮真对话，把每轮的 token、钱、耗时打出来。
 * 数字进 README，面试时能直接报。
 *
 *   npm run smoke:cost
 */
import { loadPersona, loadScene } from "../src/lib/agent/persona";
import { runTurn } from "../src/lib/agent/loop";
import { costCny, formatCost } from "../src/lib/agent/cost";
import type { Turn } from "../src/lib/agent/types";

const QUESTIONS = [
  "沈客去哪了？",
  "他住店时说过什么？",
  "那半封信是写给谁的？",
  "赵掌柜是谁？",
  "你把那枚碎玉佩藏起来了？",
];

async function main() {
  process.loadEnvFile(".env.local");
  const scene = loadScene();
  const npc = loadPersona("hutao");

  const history: Turn[] = [];
  let prompt = 0;
  let completion = 0;
  let totalMs = 0;

  for (const [index, question] of QUESTIONS.entries()) {
    const started = Date.now();
    let reply = "";
    let usage = { prompt: 0, completion: 0 };

    for await (const event of runTurn({ npc, scene, history, playerText: question })) {
      if (event.t === "delta") reply += event.v;
      if (event.t === "replace") reply = event.v;
      if (event.t === "usage") usage = event;
    }

    const ms = Date.now() - started;
    const cost = costCny(process.env.LLM_MODEL ?? "deepseek-chat", usage);
    prompt += usage.prompt;
    completion += usage.completion;
    totalMs += ms;

    console.log(
      `第 ${index + 1} 轮 | 输入 ${usage.prompt} | 输出 ${usage.completion} | ${formatCost(cost)} | ${ms}ms`,
    );
    console.log(`         > ${reply.slice(0, 48)}…`);

    history.push({ role: "player", text: question }, { role: "npc", text: reply });
  }

  const rounds = QUESTIONS.length;
  console.log("——");
  console.log(`合计 ${rounds} 轮：输入 ${prompt} / 输出 ${completion} tok`);
  console.log(
    `总成本 ${formatCost(costCny(process.env.LLM_MODEL ?? "deepseek-chat", { prompt, completion }))}，` +
      `平均每轮 ${formatCost(costCny(process.env.LLM_MODEL ?? "deepseek-chat", { prompt, completion }) / rounds)}`,
  );
  console.log(`平均延迟 ${(totalMs / rounds / 1000).toFixed(2)}s`);
}

void main();
