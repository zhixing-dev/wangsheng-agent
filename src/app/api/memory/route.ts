import { NextResponse } from "next/server";
import { pendingTurns } from "@/lib/agent/memory";
import { distill } from "@/lib/agent/summarize";
import { clientKey, take } from "@/lib/ratelimit";
import type { Turn } from "@/lib/agent/types";

export const runtime = "nodejs";

/**
 * 把"已经滑出原文窗口"的旧对话蒸成摘要。
 *
 * 无状态：前端把上一版摘要（summary + summaryUpTo）和全量 history 一起送过来，
 * 这里只算「还没蒸过、且已经出窗」的那一段，增量合并后还回去。
 * 前端每攒够 DISTILL_BATCH 轮调一次即可，平时不花这个钱。
 */

interface Body {
  summary?: string;
  summaryUpTo?: number;
  history?: Turn[];
}

export async function POST(request: Request) {
  const quota = take(clientKey(request));
  if (!quota.ok) {
    return NextResponse.json(
      { error: "今天的额度用完了，记忆也攒不动了。", resetAt: quota.resetAt },
      { status: 429, headers: { "retry-after": String(Math.ceil((quota.resetAt - Date.now()) / 1000)) } },
    );
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: "请求体不是合法 JSON" }, { status: 400 });
  }

  const history = Array.isArray(body.history) ? body.history : [];
  const memory = {
    summary: typeof body.summary === "string" ? body.summary : "",
    summaryUpTo: Number.isFinite(body.summaryUpTo) ? Number(body.summaryUpTo) : 0,
  };

  const pending = pendingTurns(history, memory);
  if (!pending.length) {
    return NextResponse.json({ summary: memory.summary, summaryUpTo: memory.summaryUpTo, distilled: 0 });
  }

  const summary = await distill(memory.summary, pending);

  return NextResponse.json({
    summary,
    summaryUpTo: memory.summaryUpTo + pending.length,
    distilled: pending.length,
  });
}
