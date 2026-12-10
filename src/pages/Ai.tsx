import { useEffect, useRef, useState } from "react";
import {
  AiChatMeta,
  AiEndpoint,
  aiChatDelete,
  aiChatList,
  aiChatLoad,
  aiChatSave,
  getSetting,
  practiceList,
  practiceStats,
  progressList,
} from "../lib/backend";
import { Card, PageHeader } from "../components/ui";

interface Msg { role: "user" | "assistant"; content: string }

export default function Ai() {
  const [endpoints, setEndpoints] = useState<AiEndpoint[]>([]);
  const [selId, setSelId] = useState<number | null>(null);
  const [sessions, setSessions] = useState<AiChatMeta[]>([]);
  const [currentId, setCurrentId] = useState<number | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    Promise.all([getSetting("ai.endpoints"), getSetting("ai.base_url"), getSetting("ai.api_key"), getSetting("ai.model")])
      .then(([eps, ab, ak, am]) => {
        let list: AiEndpoint[] = [];
        if (eps) { try { list = JSON.parse(eps) as AiEndpoint[]; } catch { /* ignore */ } }
        else if (ab || ak || am) list = [{ id: 1, name: "默认", baseUrl: ab || "https://api.openai.com/v1", apiKey: ak || "", model: am || "gpt-4o-mini" }];
        setEndpoints(list);
        if (list.length > 0) setSelId(list[0].id);
      })
      .catch(() => {});
    aiChatList().then(setSessions).catch(() => {});
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs, busy]);

  async function buildContext(): Promise<string> {
    try {
      const [stats, list, prog] = await Promise.all([practiceStats(), practiceList(30), progressList()]);
      const done = prog.filter((p) => p.status === "done").length;
      const recent = list.slice(0, 12);
      return [
        "你是 鼓动连打 DrumCombo（本地离线架子鼓练习软件）内的练习教练 AI。",
        "用户当前练习数据（本地真实记录）：",
        JSON.stringify({
          累计分钟: Math.round(stats.totalMinutes),
          练习次数: stats.totalSessions,
          按类型: stats.byKind,
          近14天: stats.dailyLast30.slice(-14),
          已完成课程小节: done,
          最近记录: recent.map((r) => ({ 类型: r.kind, 内容: r.detail, 分钟: r.minutes, 时间: r.startedAt.slice(0, 10) })),
        }),
        "请结合以上数据回答：指出薄弱项、给出可执行的练习计划（含 BPM/细分/时长建议），语气简洁直接。不要编造用户没有的数据。",
      ].join("\n");
    } catch {
      return "你是 鼓动连打 DrumCombo 内的架子鼓练习教练 AI。练习数据读取失败，请基于用户描述给出建议。";
    }
  }

  function refreshSessions() {
    aiChatList().then(setSessions).catch(() => {});
  }

  function newChat() {
    setCurrentId(null);
    setMsgs([]);
  }

  async function loadChat(id: number) {
    try {
      const chat = await aiChatLoad(id);
      setCurrentId(chat.id);
      setMsgs(chat.messages as Msg[]);
    } catch (e) {
      setErr(String((e as { message?: string })?.message ?? e));
    }
  }

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    const ep = endpoints.find((e) => e.id === selId) ?? endpoints[0];
    if (!ep || !ep.apiKey) {
      setErr("请先在「设置 → AI 教练 API 端点」中添加端点并填写 API Key");
      return;
    }
    setErr(null);
    setBusy(true);
    const history: Msg[] = [...msgs, { role: "user", content: text }];
    setMsgs(history);
    setInput("");
    let sid = currentId;
    const title = history[0].content.slice(0, 24) || "新对话";
    try {
      const system = await buildContext();
      const res = await fetch(`${ep.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ep.apiKey}` },
        body: JSON.stringify({
          model: ep.model,
          messages: [
            { role: "system", content: system },
            ...history.slice(-12).map((m) => ({ role: m.role, content: m.content })),
          ],
          temperature: 0.4,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const json = await res.json();
      const content: string = json?.choices?.[0]?.message?.content ?? "(空回复)";
      const next = [...history, { role: "assistant" as const, content }];
      setMsgs(next);
      sid = await aiChatSave(sid, title, next);
      setCurrentId(sid);
      refreshSessions();
    } catch (e) {
      setErr(String((e as { message?: string })?.message ?? e));
      aiChatSave(sid, title, history).then((id) => { setCurrentId(id); refreshSessions(); }).catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="AI 练习教练" subtitle="结合本地练习数据的指导建议" />
      <div className="p-6 grid grid-cols-[240px_1fr] gap-4 h-[calc(100vh-96px)]">
        <Card className="flex flex-col overflow-hidden">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-zinc-300">对话记录</h2>
            <button onClick={newChat} className="text-[11px] px-2.5 py-1 rounded-lg bg-violet-600 hover:bg-violet-500 text-white">＋ 新对话</button>
          </div>
          <ul className="flex-1 overflow-y-auto space-y-1 pr-1">
            {sessions.length === 0 && <li className="text-xs text-zinc-600">暂无历史对话</li>}
            {sessions.map((s) => (
              <li
                key={s.id}
                className={`group flex items-center gap-1 px-2.5 py-2 rounded-lg cursor-pointer text-xs ${
                  s.id === currentId ? "bg-violet-500/15 text-violet-300 border border-violet-500/40" : "hover:bg-zinc-800 text-zinc-300 border border-transparent"
                }`}
                onClick={() => loadChat(s.id)}
              >
                <span className="flex-1 truncate">{s.title}</span>
                <span className="text-[10px] text-zinc-600 shrink-0">{s.updatedAt.slice(5, 10)}</span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    aiChatDelete(s.id).then(() => {
                      if (currentId === s.id) newChat();
                      refreshSessions();
                    }).catch(() => {});
                  }}
                  className="opacity-0 group-hover:opacity-100 text-zinc-500 hover:text-red-400 px-1 shrink-0"
                  title="删除对话"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </Card>

        <Card className="flex flex-col overflow-hidden">
          <div className="flex items-center gap-2 mb-3">
            <span className="text-xs text-zinc-500">模型</span>
            <select
              value={selId ?? ""}
              onChange={(e) => setSelId(+e.target.value)}
              className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs min-w-56"
            >
              {endpoints.length === 0 && <option value="">未配置端点（设置中添加）</option>}
              {endpoints.map((e) => (
                <option key={e.id} value={e.id}>{e.name} · {e.model}</option>
              ))}
            </select>
          </div>
          {err && <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-sm rounded-lg px-4 py-2 mb-3">{err}</div>}
          <div className="flex-1 overflow-y-auto space-y-3 pr-1">
            {msgs.length === 0 && (
              <p className="text-sm text-zinc-600">
                示例提问：「我这周练了什么？下一步练什么？」「军鼓重音总是不稳，怎么练？」「给我定一个 30 分钟的热身计划」
              </p>
            )}
            {msgs.map((m, i) => (
              <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                <div className={`group/msg relative max-w-[80%] whitespace-pre-wrap text-sm rounded-xl px-3.5 py-2.5 select-text ${m.role === "user" ? "bg-violet-600/80 text-white" : "bg-zinc-950 border border-zinc-800 text-zinc-200"}`}>
                  {m.content}
                  <button
                    onClick={() => { navigator.clipboard.writeText(m.content).then(() => setCopied(i)); setTimeout(() => setCopied(null), 1500); }}
                    className="absolute -top-2.5 right-1 opacity-0 group-hover/msg:opacity-100 text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-600 text-zinc-300 hover:text-white"
                  >
                    {copied === i ? "已复制" : "复制"}
                  </button>
                </div>
              </div>
            ))}
            {busy && <div className="text-xs text-zinc-500">AI 思考中…</div>}
            <div ref={endRef} />
          </div>
          <div className="flex gap-2 mt-3">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && send()}
              placeholder="提问（回车发送）…"
              className="flex-1 bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
            />
            <button onClick={send} disabled={busy || !input.trim()} className="px-5 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white">
              发送
            </button>
          </div>
          <p className="text-[11px] text-zinc-600 mt-2">每次提问自动附带本地练习统计快照。</p>
        </Card>
      </div>
    </>
  );
}
