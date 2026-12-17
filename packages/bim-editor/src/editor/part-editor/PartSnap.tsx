import { Magnet } from 'lucide-react'

export function PartSnap({ unit, value, change }: { unit: 'in' | 'mm'; value: number; change: (v: number) => void }) {
  const steps = unit === 'in' ? [0.125, 0.25, 0.5, 1, 2, 6] : [1, 5, 10, 25, 50, 100]
  return <label className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border bg-background px-2 text-xs" title="Hold Alt or Option to drag freely">
    <Magnet className={'size-3.5 ' + (value ? 'text-blue-500' : 'text-muted-foreground')} />Snap
    <select className="h-full cursor-pointer bg-background font-medium" aria-label="Snap interval" value={value} onChange={e => change(+e.target.value)}>
      <option value={0}>Off</option>
      {steps.map(s => <option key={s} value={s}>{s} {unit}</option>)}
    </select>
  </label>
}
