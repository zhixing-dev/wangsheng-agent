import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import type { PersonaCard, SceneConfig } from "./types";

/**
 * 皮肤（skin）= 一套可替换的角色与剧本配置。
 *
 * - `genshin`   致敬皮：往生堂 · 胡桃/钟离/公子，只用于本地演示与面试现场
 * - `original`  公开皮：长明渡 · 柳听涛/裴敬之/谢辞，公网部署用，无 IP 风险
 *
 * 切换只改一个环境变量，引擎代码一行不动 —— 这就是"引擎与内容解耦"。
 * 每次调用都重新读环境变量，方便测试里来回切皮。
 */
export const SKINS = ["genshin", "original"] as const;
export type SkinName = (typeof SKINS)[number];

function currentSkin(): string {
  return process.env.SKIN ?? "genshin";
}

function skinDir(skin: string = currentSkin()): string {
  return path.join(process.cwd(), "src", "data", "skins", skin);
}

const cache = new Map<string, unknown>();

function readYaml<T>(file: string): T {
  const skin = currentSkin();
  const key = `${skin}/${file}`;
  if (cache.has(key)) return cache.get(key) as T;
  const raw = fs.readFileSync(path.join(skinDir(skin), file), "utf8");
  const parsed = yaml.load(raw) as T;
  cache.set(key, parsed);
  return parsed;
}

export function loadPersona(id: string): PersonaCard {
  return readYaml<PersonaCard>(path.join("npcs", `${id}.yaml`));
}

export function loadScene(): SceneConfig {
  return readYaml<SceneConfig>("case.yaml");
}

/** 列表页/前端用：只读 case.yaml 里登记的 npc id，再逐个加载 */
export function listNpcs(): PersonaCard[] {
  return loadScene().npcs.map(loadPersona);
}

/** 测试用 */
export function clearPersonaCache(): void {
  cache.clear();
}
