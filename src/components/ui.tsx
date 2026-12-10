export function PageHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <header className="px-8 pt-6 pb-4 border-b border-zinc-800 sticky top-0 bg-zinc-950/95 backdrop-blur z-10">
      <h1 className="text-xl font-semibold">{title}</h1>
      {subtitle && <p className="text-sm text-zinc-500 mt-1">{subtitle}</p>}
    </header>
  );
}

export function Card({ title, children, className = "" }: { title?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`bg-zinc-900 border border-zinc-800 rounded-xl p-5 ${className}`}>
      {title && <h2 className="text-sm font-semibold text-zinc-300 mb-3">{title}</h2>}
      {children}
    </section>
  );
}

export function StatusBadge({ status }: { status: "NOT_STARTED" | "IN_PROGRESS" | "IMPLEMENTED" | "TESTED" | "BLOCKED" }) {
  const colors: Record<string, string> = {
    NOT_STARTED: "bg-zinc-800 text-zinc-500",
    IN_PROGRESS: "bg-amber-500/15 text-amber-400",
    IMPLEMENTED: "bg-sky-500/15 text-sky-400",
    TESTED: "bg-emerald-500/15 text-emerald-400",
    BLOCKED: "bg-red-500/15 text-red-400",
  };
  const labels: Record<string, string> = {
    NOT_STARTED: "未开始",
    IN_PROGRESS: "开发中",
    IMPLEMENTED: "已实现",
    TESTED: "已测试",
    BLOCKED: "受阻",
  };
  return (
    <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-medium ${colors[status]}`}>
      {labels[status]}
    </span>
  );
}
