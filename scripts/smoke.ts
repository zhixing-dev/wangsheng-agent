/**
 * 冒烟脚本：不启动 Next，直接跑一轮真实对话，用来验证 prompt 和模型。
 *
 *   npm run smoke -- hutao "沈客去哪了？"
 */
import { buildMessages } from "../src/lib/agent/loop";
import { loadPersona, loadScene } from "../src/lib/agent/persona";
import { streamChat } from "../src/lib/llm";

async function main() {
  process.loadEnvFile(".env.local");

  const npcId = process.argv[2] ?? "hutao";
  const playerText = process.argv[3] ?? "沈客去哪了？";

  const npc = loadPersona(npcId);
  const scene = loadScene();
  const messages = buildMessages({ npc, scene, history: [], playerText });

  console.log(`[${npc.name} / ${npc.role}]`);
  console.log(`玩家：${playerText}\n`);

  const startedAt = Date.now();
  let reply = "";
  for await (const chunk of streamChat(messages)) {
    reply += chunk;
    process.stdout.write(chunk);
  }

  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`\n\n--- ${npc.name} | ${seconds}s | ${reply.length} 字 ---`);
}

void main();
