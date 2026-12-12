import { NavLink, Route, Routes } from "react-router-dom";
import { useEffect } from "react";
import { getSetting } from "./lib/backend";
import Home from "./pages/Home";
import Metronome from "./pages/Metronome";
import TempoTasks from "./pages/TempoTasks";
import Repo from "./pages/Repo";
import Scores from "./pages/Scores";
import Library from "./pages/Library";
import Courses from "./pages/Courses";
import Analysis from "./pages/Analysis";
import PdfPage from "./pages/PdfPage";
import Midi from "./pages/Midi";
import Practice from "./pages/Practice";
import TrainingPlans from "./pages/TrainingPlans";
import Calendar from "./pages/Calendar";
import Settings from "./pages/Settings";
import Ai from "./pages/Ai";
import { SHOW_ANALYSIS } from "./lib/flags";

const nav = [
  { to: "/", label: "练习总览", icon: "◈", end: true },
  { to: "/metronome", label: "节拍器", icon: "♩" },
  { to: "/scores", label: "鼓谱工作台", icon: "𝄢" },
  { to: "/repo", label: "数据仓库", icon: "🗄" },
  ...(SHOW_ANALYSIS ? [{ to: "/analysis", label: "音频分析", icon: "∿" }] : []),
  { to: "/pdf", label: "PDF 鼓谱", icon: "▣" },
  { to: "/midi", label: "MIDI 电子鼓", icon: "⬡" },
  { to: "/practice", label: "练习记录", icon: "◷" },
  { to: "/plans", label: "训练计划", icon: "≣" },
  { to: "/calendar", label: "训练日历", icon: "▦" },
  { to: "/ai", label: "AI 教练", icon: "✦" },
  { to: "/settings", label: "设置", icon: "⚙" },
];

export default function App() {
  useEffect(() => {
    getSetting("ui.theme")
      .then((t) => {
        document.documentElement.dataset.theme = t === "light" ? "light" : "dark";
      })
      .catch(() => {});
  }, []);

  return (
    <div className="flex h-screen">
      <aside className="w-52 shrink-0 border-r border-zinc-800 bg-zinc-900 flex flex-col">
        <div className="px-4 py-4 border-b border-zinc-800">
          <div className="text-lg font-bold tracking-wide text-violet-400">鼓动连打</div>
          <div className="text-[11px] text-zinc-500">DrumCombo</div>
        </div>
        <nav className="flex-1 overflow-y-auto py-2">
          {nav.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) =>
                `flex items-center gap-3 px-4 py-2.5 text-sm transition-colors ${
                  isActive
                    ? "bg-violet-500/15 text-violet-300 border-r-2 border-violet-400"
                    : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                }`
              }
            >
              <span className="w-5 text-center">{n.icon}</span>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="px-4 py-3 text-[11px] text-zinc-600 border-t border-zinc-800">
          v0.1
        </div>
      </aside>
      <main className="flex-1 overflow-y-auto">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/metronome" element={<Metronome />} />
          <Route path="/tempo-tasks" element={<TempoTasks />} />
          <Route path="/scores" element={<Scores />} />
          <Route path="/library" element={<Library />} />
          <Route path="/repo" element={<Repo />} />
          <Route path="/courses" element={<Courses />} />
          {SHOW_ANALYSIS && <Route path="/analysis" element={<Analysis />} />}
          <Route path="/pdf" element={<PdfPage />} />
          <Route path="/midi" element={<Midi />} />
          <Route path="/practice" element={<Practice />} />
          <Route path="/plans" element={<TrainingPlans />} />
          <Route path="/calendar" element={<Calendar />} />
          <Route path="/ai" element={<Ai />} />
          <Route path="/settings" element={<Settings />} />
        </Routes>
      </main>
    </div>
  );
}
