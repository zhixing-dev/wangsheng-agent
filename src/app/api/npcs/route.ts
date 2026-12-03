import { NextResponse } from "next/server";
import { listNpcs, loadScene } from "@/lib/agent/persona";
import { toSafeVerdict } from "@/lib/agent/verdict";

export const runtime = "nodejs";

export async function GET() {
  const scene = loadScene();
  return NextResponse.json({
    scene: {
      title: scene.title,
      logline: scene.logline,
      setting: scene.setting,
      hint: scene.hint ?? null,
      notice: scene.notice ?? null,
      // 只发名字和 id，别把物证的描述和答案一起漏出去
      evidence: (scene.evidence ?? []).map((item) => ({ id: item.id, name: item.name })),
      // 结案问卷：answer 字段在下发前就被摘掉了
      verdict: scene.verdict ? toSafeVerdict(scene.verdict) : null,
    },
    npcs: listNpcs().map((npc) => ({
      id: npc.id,
      name: npc.name,
      role: npc.role,
      avatar: npc.avatar ?? null,
    })),
  });
}
