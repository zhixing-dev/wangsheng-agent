/**
 * 记忆模块冒烟：不用开服务器，直接跑一遍"蒸摘要"。
 *
 * 用法：npm run smoke:memory
 * 它会打印：这批对话有多少条、蒸掉多少条、摘要长什么样。
 */

import { pendingTurns, shouldDistill } from "../src/lib/agent/memory";
import { distill } from "../src/lib/agent/summarize";
import { EMPTY_MEMORY } from "../src/lib/agent/types";
import type { Turn } from "../src/lib/agent/types";

function makeHistory(): Turn[] {
  const asks = [
    "沈客去哪了？",
    "天字号房为什么空着？",
    "桌上那半封信是谁写的？",
    "这枚碎玉佩你认得吗？",
    "后门那片湿泥是什么时候的？",
    "住宿账本能给我看看吗？",
    "昨夜有没有人从后门出去？",
    "赵掌柜你认识吗？",
    "沈客住店时说过什么？",
    "你昨晚在哪？",
    "城门口的记录你查过没有？",
    "还有谁问过沈客的事？",
  ];

  const history: Turn[] = [];
  for (const ask of asks) {
    history.push({ role: "player", text: ask });
    history.push({ role: "npc", text: "【擦着杯子，没抬头】客官问这么多，是要住店还是要查案？" });
  }
  return history;
}

async function main() {
  process.loadEnvFile(".env.local");

  const history = makeHistory();
  const memory = EMPTY_MEMORY;

  const pending = pendingTurns(history, memory);
  console.log(`历史 ${history.length} 条，其中该蒸的有 ${pending.length} 条（够一批：${shouldDistill(history, memory)}）`);
  if (!pending.length) {
    console.log("没有要蒸的，攒够了再来。");
    return;
  }

  const started = Date.now();
  const summary = await distill(memory.summary, pending);
  const cost = Date.now() - started;

  console.log(`\n摘要（${summary.length} 字，耗时 ${cost}ms）：`);
  console.log(summary);

  const next = { summary, summaryUpTo: memory.summaryUpTo + pending.length };
  console.log(`\n更新后的记忆：summaryUpTo=${next.summaryUpTo}，还有 ${pendingTurns(history, next).length} 条待蒸`);
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
