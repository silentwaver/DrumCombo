import { PageHeader, Card } from "../components/ui";

export function Placeholder({ phase, items }: { phase: string; items: string[] }) {
  return (
    <Card title={`计划（${phase}）`}>
      <ul className="space-y-1.5">
        {items.map((x) => (
          <li key={x} className="text-sm text-zinc-400 flex gap-2">
            <span className="text-zinc-600">○</span>
            {x}
          </li>
        ))}
      </ul>
      <p className="text-xs text-zinc-600 mt-4">本模块尚未实现，避免以界面冒充功能。</p>
    </Card>
  );
}

export function SimplePage({ title, subtitle, phase, items }: { title: string; subtitle: string; phase: string; items: string[] }) {
  return (
    <>
      <PageHeader title={title} subtitle={subtitle} />
      <div className="p-8">
        <Placeholder phase={phase} items={items} />
      </div>
    </>
  );
}
