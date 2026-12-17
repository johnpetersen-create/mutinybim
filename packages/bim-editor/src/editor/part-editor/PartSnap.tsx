import { Magnet } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'

export function PartSnap({ unit, value, change }: { unit: 'in' | 'mm'; value: number; change: (v: number) => void }) {
  const steps = unit === 'in' ? [0.125, 0.25, 0.5, 1, 2, 6] : [1, 5, 10, 25, 50, 100]
  return <div className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border bg-background px-2 text-xs" title="Hold Alt or Option to drag freely">
    <Magnet className={'size-3.5 ' + (value ? 'text-info-600' : 'text-muted-foreground')} />
    <span>Snap</span>
    <Select value={String(value)} onValueChange={v => change(Number(v))}>
      <SelectTrigger size="sm" aria-label="Snap interval" className="h-6 w-auto border-0 bg-transparent px-1 font-medium shadow-none">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="0">Off</SelectItem>
        {steps.map(s => <SelectItem key={s} value={String(s)}>{s} {unit}</SelectItem>)}
      </SelectContent>
    </Select>
  </div>
}
