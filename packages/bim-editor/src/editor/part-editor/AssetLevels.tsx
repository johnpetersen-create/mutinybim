import { DETAIL_LEVELS } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'

export function Levels({ value, set }: { value: readonly typeof DETAIL_LEVELS[number][]; set: (v: typeof DETAIL_LEVELS[number][]) => void }) {
  return <fieldset>
    <legend className="mb-1 font-medium">Show at detail levels</legend>
    <div className="flex flex-wrap gap-1">
      {DETAIL_LEVELS.map(level => <Button size="sm" type="button" key={level} className="flex-1 capitalize"
        variant={value.includes(level) ? 'default' : 'outline'} aria-pressed={value.includes(level)}
        disabled={value.length === 1 && value.includes(level)}
        onClick={() => set(value.includes(level) ? value.filter(v => v !== level) : [...value, level])}>{level}</Button>)}
    </div>
  </fieldset>
}
