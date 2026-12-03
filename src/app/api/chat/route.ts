import { NextResponse } from "next/server";
import { loadPersona, loadScene } from "@/lib/agent/persona";
import { runTurn } from "@/lib/agent/loop";
import { extractEvidenceEvents } from "@/lib/agent/memory";
import { clientKey, take } from "@/lib/ratelimit";
import type { Turn } from "@/lib/agent/types";

export const runtime = "nodejs";

interface Body {
  npcId?: string;
  playerText?: string;
  history?: Turn[];
  /** 旧对话蒸出来的摘要，前端持有并回传 */
  summary?: string;
}

export async function POST(request: Request) {
  // 先扣额度，再干活：公网接口能被人白嫖服务端的 key，这里是第一道闸
  const quota = take(clientKey(request));
  if (!quota.ok) {
    return NextResponse.json(
      {
        error: `今天的 ${quota.limit} 轮提问额度用完了。明天再来，或者让对方临时调高 RATE_LIMIT_PER_DAY。`,
        resetAt: quota.resetAt,
      },
      { status: 429, headers: { "retry-after": String(Math.ceil((quota.resetAt - Date.now()) / 1000)) } },
    );
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: "请求体不是合法 JSON" }, { status: 400 });
  }

  const npcId = body.npcId?.trim();
  const playerText = body.playerText?.trim();
  if (!npcId || !playerText) {
    return NextResponse.json({ error: "缺少 npcId 或 playerText" }, { status: 400 });
  }

  let npc;
  try {
    npc = loadPersona(npcId);
  } catch {
    return NextResponse.json({ error: `找不到角色 ${npcId}` }, { status: 404 });
  }

  const scene = loadScene();
  const history = Array.isArray(body.history) ? body.history.slice(-40) : [];
  const summary = typeof body.summary === "string" ? body.summary : "";

  // 事件账本由服务端确定性重算：不信任前端传的，也不会多花一分钱 token
  const events = extractEvidenceEvents(history, scene.evidence ?? []);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const push = (event: unknown) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };

      try {
        for await (const event of runTurn({ npc, scene, history, playerText, summary, events })) {
          push(event);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        push({ t: "error", v: `生成失败：${message}` });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
      "x-ratelimit-remaining": String(quota.remaining),
      "x-ratelimit-limit": String(quota.limit),
    },
  });
}
