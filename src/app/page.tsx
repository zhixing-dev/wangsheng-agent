"use client";

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { shouldDistill } from "@/lib/agent/memory";
import { formatCost } from "@/lib/agent/cost";
import type {
  Action,
  AgentEvent,
  JudgeReport,
  Phase,
  SafeVerdict,
  SessionMemory,
} from "@/lib/agent/types";

interface NpcMeta {
  id: string;
  name: string;
  role: string;
  avatar: string | null;
}

interface EvidenceMeta {
  id: string;
  name: string;
}

interface SceneMeta {
  title: string;
  logline: string;
  setting: string;
  hint: string | null;
  notice: string | null;
  evidence: EvidenceMeta[];
  verdict: SafeVerdict | null;
}

interface Turn {
  role: "player" | "npc";
  text: string;
  /** 玩家这一轮做了什么（由服务端解析） */
  action?: Action;
}

const PLAYER_AVATAR = "/avatars/player.svg";

const PHASE_LABEL: Record<Phase, string> = {
  opening: "问询",
  press: "逼问",
  accuse: "指认",
};

/** 把【动作/神态】从台词里挑出来单独上色，别让它跟人话糊成一团 */
function renderLine(text: string): ReactNode[] {
  return text.split(/(【[^】]*】)/g).map((part, index) => {
    if (part.startsWith("【") && part.endsWith("】")) {
      return (
        <em key={index} className="stage-dir">
          {part}
        </em>
      );
    }
    return <span key={index}>{part}</span>;
  });
}

function Avatar({ src, name }: { src: string | null; name: string }) {
  if (!src) {
    return <span className="avatar fallback">{name.slice(0, 1)}</span>;
  }
  return <img className="avatar" src={src} alt={name} width={40} height={40} />;
}

/** 玩家动作的标签：只显示有信息量的那两种，提问不用标 */
function ActionTag({ action }: { action: Action }) {
  if (action.tool === "show_evidence") {
    return <span className="act">出示 · {action.evidenceName}</span>;
  }
  if (action.tool === "accuse") {
    return <span className="act">指认</span>;
  }
  return null;
}

export default function Page() {
  const [scene, setScene] = useState<SceneMeta | null>(null);
  const [npcs, setNpcs] = useState<NpcMeta[]>([]);
  const [active, setActive] = useState("");
  const [threads, setThreads] = useState<Record<string, Turn[]>>({});
  const [memories, setMemories] = useState<Record<string, SessionMemory>>({});
  const [phases, setPhases] = useState<Record<string, Phase>>({});
  const [shown, setShown] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [debating, setDebating] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [report, setReport] = useState<JudgeReport | null>(null);
  const [judging, setJudging] = useState(false);
  const [totals, setTotals] = useState({
    turns: 0,
    prompt: 0,
    completion: 0,
    costCny: 0,
    latencySum: 0,
  });
  const [last, setLast] = useState<{ latencyMs: number; costCny: number } | null>(null);
  const bottom = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/npcs")
      .then((res) => res.json())
      .then((data: { scene: SceneMeta; npcs: NpcMeta[] }) => {
        if (!alive) return;
        setScene(data.scene);
        setNpcs(data.npcs);
        setActive(data.npcs[0]?.id ?? "");
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    return () => {
      alive = false;
    };
  }, []);

  const thread = threads[active] ?? [];
  const memory = memories[active] ?? { summary: "", summaryUpTo: 0 };
  const phase = phases[active] ?? "opening";
  const activeNpc = npcs.find((npc) => npc.id === active);
  const asked = thread.filter((turn) => turn.role === "player").length;
  const verdict = scene?.verdict ?? null;

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [threads, active, busy]);

  /**
   * 把滑出窗口的旧对话蒸成摘要。
   * 失败就算了——摘要只是锦上添花，不能因为它把对话卡住。
   */
  async function remember(npcId: string, history: Turn[], current: SessionMemory) {
    try {
      const res = await fetch("/api/memory", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          summary: current.summary,
          summaryUpTo: current.summaryUpTo,
          history: history.map((turn) => ({ role: turn.role, text: turn.text })),
        }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as SessionMemory & { distilled?: number };
      if (!data?.summary) return;
      setMemories((prev) => ({
        ...prev,
        [npcId]: { summary: data.summary, summaryUpTo: data.summaryUpTo },
      }));
    } catch {
      // 静默失败
    }
  }

  function patchLastNpc(npcId: string, text: string) {
    setThreads((prev) => {
      const list = [...(prev[npcId] ?? [])];
      list[list.length - 1] = { role: "npc", text };
      return { ...prev, [npcId]: list };
    });
  }

  async function send(textArg?: string) {
    const text = (textArg ?? input).trim();
    const npcId = active;
    if (!text || !npcId || busy) return;

    const history = threads[npcId] ?? [];
    const memoryNow = memories[npcId] ?? { summary: "", summaryUpTo: 0 };
    const playerIndex = history.length;
    setInput("");
    setError("");
    setBusy(true);
    setThreads((prev) => ({
      ...prev,
      [npcId]: [...history, { role: "player", text }, { role: "npc", text: "" }],
    }));

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ npcId, playerText: text, history, summary: memoryNow.summary }),
      });
      if (!res.ok || !res.body) {
        const raw = await res.text().catch(() => "");
        let message = raw;
        try {
          const parsed = JSON.parse(raw) as { error?: string };
          if (parsed?.error) message = parsed.error;
        } catch {
          // 不是 JSON，就用原文
        }
        throw new Error(message || `HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let acc = "";

      const handle = (event: AgentEvent) => {
        if (event.t === "meta") {
          setPhases((prev) => ({ ...prev, [npcId]: event.phase }));
          setThreads((prev) => {
            const list = [...(prev[npcId] ?? [])];
            const target = list[playerIndex];
            if (target) list[playerIndex] = { ...target, action: event.action };
            return { ...prev, [npcId]: list };
          });
          if (event.action.tool === "show_evidence") {
            const id = event.action.evidenceId;
            setShown((prev) => (prev.includes(id) ? prev : [...prev, id]));
          }
          return;
        }
        if (event.t === "delta") {
          acc += event.v;
          patchLastNpc(npcId, acc);
          return;
        }
        if (event.t === "replace") {
          acc = event.v;
          patchLastNpc(npcId, acc);
          return;
        }
        if (event.t === "usage") {
          setTotals((prev) => ({
            turns: prev.turns + 1,
            prompt: prev.prompt + event.prompt,
            completion: prev.completion + event.completion,
            costCny: prev.costCny + event.costCny,
            latencySum: prev.latencySum + event.latencyMs,
          }));
          setLast(event);
          return;
        }        if (event.t === "error") {
          setError(event.v);
        }
      };

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            handle(JSON.parse(line) as AgentEvent);
          } catch {
            // 半行或坏行，跳过
          }
        }
      }

      // 这一轮说完，看看是不是该蒸一次旧对话了
      const finished: Turn[] = [
        ...history,
        { role: "player", text },
        { role: "npc", text: acc },
      ];
      if (shouldDistill(finished, memoryNow)) {
        void remember(npcId, finished, memoryNow);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      patchLastNpc(npcId, "【一时语塞……】生成失败了，稍后再问一次。");
    } finally {
      setBusy(false);
    }
  }

  /** 点物证 = 把它摆到对方面前，不用自己组织语言 */
  function present(evidence: EvidenceMeta) {
    if (busy) return;
    void send(`我把「${evidence.name}」摆在他面前`);
  }

  async function submitVerdict() {
    if (judging) return;
    setJudging(true);
    setError("");
    try {
      const res = await fetch("/api/verdict", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ answers }),
      });
      const data = (await res.json()) as JudgeReport & { error?: string };
      if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setJudging(false);
    }
  }

  const answeredAll = verdict
    ? verdict.questions.every((question) => Boolean(answers[question.id]))
    : false;

  return (
    <main className="app">
      <header className="top">
        <span className="seal">往</span>
        <div>
          <h1>{scene?.title ?? "往生堂 · 第七十七位客人"}</h1>
          <p>{scene?.logline ?? "暴雨封港的清晨，天字号房空了。"}</p>
        </div>
        <span className="memo phase">
          第 {asked} 问 · {PHASE_LABEL[phase]}
        </span>
        {memory.summary && (
          <span className="memo" title={memory.summary}>
            记忆 · 已压缩 {memory.summaryUpTo} 条
          </span>
        )}
        {totals.turns > 0 && (
          <span
            className="memo cost"
            title={`累计输入 ${totals.prompt} tokens，输出 ${totals.completion} tokens`}
          >
            {totals.turns} 轮 · {(totals.prompt + totals.completion).toLocaleString()} tok ·{" "}
            {formatCost(totals.costCny)} · 均 {(totals.latencySum / totals.turns / 1000).toFixed(2)}s
            {last ? `（上一轮 ${formatCost(last.costCny)} / ${(last.latencyMs / 1000).toFixed(2)}s）` : ""}
          </span>
        )}
      </header>

      <nav className="tabs">
        {npcs.map((npc) => (
          <button
            key={npc.id}
            type="button"
            className={npc.id === active ? "tab on" : "tab"}
            onClick={() => setActive(npc.id)}
          >
            <Avatar src={npc.avatar} name={npc.name} />
            <span className="tab-text">
              <strong>{npc.name}</strong>
              <small>{npc.role}</small>
            </span>
          </button>
        ))}
      </nav>

      {scene && scene.evidence.length > 0 && (
        <div className="rail">
          <span className="rail-label">物证</span>
          {scene.evidence.map((item) => (
            <button
              key={item.id}
              type="button"
              className={shown.includes(item.id) ? "chip done" : "chip"}
              onClick={() => present(item)}
              disabled={busy}
              title="点一下，就当着你把东西摆在他面前"
            >
              {item.name}
            </button>
          ))}
        </div>
      )}

      <section className="stage">
        {thread.length === 0 && (
          <p className="hint">
            {scene?.hint ?? "去问问这里的人吧——他们看起来都不太想让你查下去。"}
          </p>
        )}

        {thread.map((turn, index) => {
          const isPlayer = turn.role === "player";
          const isLast = index === thread.length - 1;
          const stillThinking = !isPlayer && isLast && busy && turn.text === "";

          return (
            <div key={index} className={isPlayer ? "msg player" : "msg npc"}>
              <Avatar
                src={isPlayer ? PLAYER_AVATAR : activeNpc?.avatar ?? null}
                name={isPlayer ? "你" : activeNpc?.name ?? "堂中人"}
              />
              <div className="body">
                <span className="who">{isPlayer ? "你" : activeNpc?.name ?? "堂中人"}</span>
                {turn.action && <ActionTag action={turn.action} />}
                <p>
                  {stillThinking ? (
                    <span className="dots">
                      <i />
                      <i />
                      <i />
                    </span>
                  ) : (
                    renderLine(turn.text)
                  )}
                </p>
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </section>

      {error && <p className="error">{error}</p>}

      <footer className="composer">
        <textarea
          rows={2}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
          placeholder="你要说什么？（试试：把玉佩给他看 / 我指认赵元）"
        />
        <button type="button" onClick={() => void send()} disabled={busy || !input.trim()}>
          {busy ? "……" : "说"}
        </button>
        {verdict && (
          <button
            type="button"
            className="verdict-btn"
            onClick={() => {
              setReport(null);
              setDebating(true);
            }}
            disabled={busy}
            title="不再问了，直接把话说圆"
          >
            结案
          </button>
        )}
      </footer>

      {scene?.notice && <p className="notice">{scene.notice.trim()}</p>}

      {debating && verdict && (
        <div className="overlay" role="dialog" aria-modal="true">
          <div className="sheet">
            {report ? (
              <>
                <h2 className={report.tier}>
                  {report.tier === "perfect"
                    ? "真相大白"
                    : report.tier === "partial"
                      ? "半对半错"
                      : "你查错了"}
                </h2>
                <p className="score">
                  {report.score} / {report.total} 分
                </p>
                <ul className="reviews">
                  {report.results.map((item) => (
                    <li key={item.id} className={item.correct ? "right" : "wrong"}>
                      <strong>{item.correct ? "✓" : "✗"} {item.prompt}</strong>
                      <span>你的说法：{item.chosen}</span>
                      {!item.correct && <span>真正的情形：{item.expected}</span>}
                    </li>
                  ))}
                </ul>
                <p className="ending">{report.ending}</p>
                <div className="sheet-actions">
                  <button type="button" onClick={() => window.location.reload()}>
                    重新开一局
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      setDebating(false);
                      setReport(null);
                    }}
                  >
                    再问几句
                  </button>
                </div>
              </>
            ) : (
              <>
                <h2>结案</h2>
                <p className="intro">{verdict.intro ?? "把你知道的说清楚。"}</p>
                {verdict.questions.map((question) => (
                  <fieldset key={question.id} className="q">
                    <legend>{question.prompt}</legend>
                    {question.options.map((option) => (
                      <label
                        key={option.id}
                        className={answers[question.id] === option.id ? "opt on" : "opt"}
                      >
                        <input
                          type="radio"
                          name={question.id}
                          checked={answers[question.id] === option.id}
                          onChange={() =>
                            setAnswers((prev) => ({ ...prev, [question.id]: option.id }))
                          }
                        />
                        {option.label}
                      </label>
                    ))}
                  </fieldset>
                ))}
                <div className="sheet-actions">
                  <button type="button" onClick={() => void submitVerdict()} disabled={!answeredAll || judging}>
                    {judging ? "判分中……" : "提交"}
                  </button>
                  <button type="button" className="ghost" onClick={() => setDebating(false)}>
                    再问问
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
