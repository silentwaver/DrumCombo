import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import Library from "./Library";
import Courses from "./Courses";
import TempoTasks from "./TempoTasks";
import { PageHeader } from "../components/ui";

const TABS = [
  { key: "library", label: "鼓谱库" },
  { key: "courses", label: "课程库" },
  { key: "tempo", label: "变速任务" },
] as const;

export default function Repo() {
  const [params, setParams] = useSearchParams();
  const initial = (params.get("tab") as typeof TABS[number]["key"]) || "library";
  const [tab, setTab] = useState<typeof TABS[number]["key"]>(
    TABS.some((t) => t.key === initial) ? initial : "library",
  );

  return (
    <>
      <PageHeader title="数据仓库" subtitle="鼓谱库 · 课程库 · 变速任务" />
      <div className="px-8 pt-4">
        <div className="flex gap-1 border-b border-zinc-800 mb-4">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => {
                setTab(t.key);
                setParams({ tab: t.key });
              }}
              className={`px-5 py-2.5 text-sm border-b-2 -mb-px transition-colors ${
                tab === t.key ? "border-violet-400 text-violet-300" : "border-transparent text-zinc-500 hover:text-zinc-300"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="px-8 pb-8">
        {tab === "library" && <Library embedded />}
        {tab === "courses" && <Courses embedded />}
        {tab === "tempo" && <TempoTasks embedded />}
      </div>
    </>
  );
}
