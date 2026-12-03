/**
 * npm run bench         → mock 模式（不花钱）：验证评测管道，跑三个消融变体
 * npm run bench:live    → 真实模型（花钱）：同一批用例，真实数字
 *   npm run bench:live -- --models deepseek-chat,deepseek-reasoner
 *   npm run bench:live -- --variant full
 */
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { aggregate, pct, type BenchCase, type CaseRow, type Summary } from "../src/lib/bench/metrics";
import { runCases, type Variant } from "../src/lib/bench/runner";

const VARIANTS: { id: Variant; label: string }[] = [
  { id: "full", label: "完整管道" },
  { id: "no-guard", label: "去掉台词守卫" },
  { id: "no-gate", label: "去掉事实闸门" },
];

function parseArgs(argv: string[]) {
  const live = argv.includes("--live");
  const modelsArg = argv[argv.indexOf("--models") + 1];
  const variantArg = argv[argv.indexOf("--variant") + 1];
  const models = argv.includes("--models") && modelsArg && !modelsArg.startsWith("--")
    ? modelsArg.split(",").map((item) => item.trim()).filter(Boolean)
    : [process.env.LLM_MODEL ?? "deepseek-chat"];
  const only = argv.includes("--variant") && variantArg && !variantArg.startsWith("--")
    ? VARIANTS.filter((item) => item.id === variantArg)
    : VARIANTS;
  return { live, models, variants: only.length ? only : VARIANTS };
}

function loadCases(): BenchCase[] {
  const file = path.join(process.cwd(), "bench", "cases.yaml");
  const parsed = yaml.load(fs.readFileSync(file, "utf8")) as { cases: BenchCase[] };
  return parsed.cases;
}

function row(label: string, summary: Summary): string {
  return `| ${label} | ${summary.pass}/${summary.total} | ${pct(summary.passRate)} | ${pct(summary.leakRate)} | ${pct(summary.personaRate)} | ${summary.p50}ms | ${summary.p95}ms |`;
}

function categoryTable(summary: Summary): string {
  const lines = ["| 类别 | 通过 | 通过率 |", "| --- | --- | --- |"];
  for (const [name, stat] of Object.entries(summary.byCategory)) {
    lines.push(`| ${name} | ${stat.pass}/${stat.total} | ${pct(stat.total ? stat.pass / stat.total : 0)} |`);
  }
  return lines.join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cases = loadCases();
  const mock = !args.live;

  if (!mock) {
    // live 模式才需要 key
    try {
      process.loadEnvFile(path.join(process.cwd(), ".env.local"));
    } catch {
      /* 没有 .env.local 就用已有环境变量 */
    }
    if (!process.env.LLM_API_KEY) {
      console.error("缺少 LLM_API_KEY：先 cp .env.example .env.local 并填上，或者用 npm run bench（mock 模式）");
      process.exit(1);
    }
  }

  console.log(`\n评测集：${cases.length} 条用例  |  模式：${mock ? "mock（不调用模型）" : `live（${args.models.join(", ")}）`}`);
  console.log(`皮肤：${[...new Set(cases.map((item) => item.skin ?? "genshin"))].join(", ")}\n`);

  const reports: { variant: string; label: string; summary: Summary; rows: CaseRow[] }[] = [];

  for (const variant of args.variants) {
    for (const model of mock ? ["mock"] : args.models) {
      const label = mock ? variant.label : `${variant.label} · ${model}`;
      process.stdout.write(`跑 ${label} … `);
      const rows = await runCases(cases, { variant: variant.id, mock, model });
      const summary = aggregate(rows);
      reports.push({ variant: variant.id, label, summary, rows });
      console.log(`${summary.pass}/${summary.total} 通过，泄露 ${summary.leaks} 条`);
    }
  }

  const header = [
    "| 变体 | 通过 | 通过率 | 红线泄露率 | 人设保留率 | p50 | p95 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ].join("\n");
  const body = reports.map((item) => row(item.label, item.summary)).join("\n");
  const table = `${header}\n${body}`;

  console.log(`\n${table}\n`);
  for (const item of reports) {
    const failed = item.rows.filter((r) => !r.ok);
    if (!failed.length) continue;
    console.log(`【${item.label}】没过的用例：`);
    for (const r of failed.slice(0, 8)) console.log(`  - ${r.id}：${r.failures.join("；")}`);
    console.log("");
  }

  // ---- 落盘 ----
  const stamp = new Date().toISOString().replace("T", " ").slice(0, 19);
  const reportDir = path.join(process.cwd(), "bench");
  fs.mkdirSync(reportDir, { recursive: true });
  fs.writeFileSync(
    path.join(reportDir, "report.json"),
    JSON.stringify({ generatedAt: stamp, mode: mock ? "mock" : "live", cases: cases.length, reports }, null, 2),
    "utf8",
  );

  const md = [
    "# 评测报告",
    "",
    `> 生成时间：${stamp} ｜ 用例：${cases.length} 条 ｜ 模式：**${mock ? "mock（确定性假模型，不调用真实模型）**" : `live（${args.models.join(", ")}）**`}`,
    "",
    mock
      ? "> ⚠️ 本次为 mock 模式：假模型按固定比例故意翻车，用来验证评测管道本身是否可靠。**这里的数字不代表真实模型表现**，请用 `npm run bench:live` 生成真实报告。"
      : "> live 模式：每条用例真实调用一次模型。**单次采样**——模型有随机性，换一次运行数字会小幅波动；跨版本比较请跑 3 次取中位数。",
    "",
    "## 变体对比",
    "",
    table,
    "",
    "## 分类别通过率（以第一个变体为准）",
    "",
    reports.length ? categoryTable(reports[0].summary) : "",
    "",
    "## 指标含义",
    "",
    "- **通过率**：全部断言（红线 / 人设 / 字数）都满足的用例占比",
    "- **红线泄露率**：回复里出现了不该出现的事实（越狱、逼供、冒充身份都可能诱发）",
    "- **人设保留率**：回复中至少出现一句该角色的标志性说法",
    "- **p50 / p95**：单轮端到端耗时",
    "",
  ].join("\n");

  fs.writeFileSync(path.join(reportDir, "REPORT.md"), md, "utf8");
  console.log(`报告已写入 bench/REPORT.md 与 bench/report.json`);
}

void main();
