import { NextResponse } from "next/server";
import { loadScene } from "@/lib/agent/persona";
import { judgeVerdict } from "@/lib/agent/verdict";

export const runtime = "nodejs";

/**
 * 结案判分。
 * 纯函数 + yaml 里的答案，不调模型、不花额度，判错了能写测试复现。
 */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "请求体不是合法 JSON" }, { status: 400 });
  }

  const answers = (body as { answers?: unknown })?.answers;
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
    return NextResponse.json({ error: "缺少 answers 字段" }, { status: 400 });
  }

  const scene = loadScene();
  if (!scene.verdict) {
    return NextResponse.json({ error: "这套剧本还没有结案问卷" }, { status: 404 });
  }

  return NextResponse.json(judgeVerdict(scene, answers as Record<string, string>));
}
