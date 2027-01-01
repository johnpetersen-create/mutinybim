'use client'

import { useCallback, useMemo, useState } from 'react'
import { Crosshair, Pin, PinOff } from 'lucide-react'
import { formRoute, type FormRoute, type FormScheduleDefinition, type ModelState } from '@permitzip/bim-kernel'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group'
import { FormRouteView, type FormRouteViewOptions } from './FormRouteView'
import { pinnedStanding, type PinnedRoute } from './pinned-routes'

interface Props {
  readonly model: ModelState
  readonly form: FormScheduleDefinition
  readonly pinned: PinnedRoute | null
  readonly onPin: (value: PinnedRoute | null) => void
  readonly selected: string | null
  readonly onSelect: (id: string) => void
  readonly onShowInModel: (elementIds: readonly string[]) => void
}

function Snapshot({ revision, digest }: { readonly revision: number; readonly digest: string }) {
  return (
    <span className="text-muted-foreground">
      Revision {revision} · snapshot <span className="font-mono" title={digest}>{digest.slice(0, 23)}</span>
    </span>
  )
}

/**
 * The route a form schedule solved, in plan and profile. The live one is read
 * from the model being drawn, so it can't be an earlier answer arriving late. A
 * pinned one is what was on screen when a person kept it; only they replace it.
 */
export function FormRoutePanel({ model, form, pinned, onPin, selected, onSelect, onShowInModel }: Props) {
  const read = useMemo(() => formRoute(model, form), [model, form])
  const live = 'route' in read ? read.route : null
  const [chosen, setChosen] = useState<string | null>(null)
  const [profile, setProfile] = useState(false)
  const [outlet, setOutlet] = useState<string | null>(null)
  const quantities = (live ?? pinned?.route)?.quantities ?? []
  const quantity = quantities.find((q) => q.id === chosen)?.id ?? quantities[0]?.id ?? ''

  const isOutlet = (route: FormRoute | null | undefined, id: string | null) => route?.marks.some((m) => m.kind === 'outlet' && m.id === id) ?? false
  const to = isOutlet(live, selected) || isOutlet(pinned?.route, selected) ? selected : outlet
  const pick = useCallback(
    (id: string, target: string | null) => {
      // Picking a pipe in a profile keeps the path it is on.
      if (target) setOutlet(target)
      onSelect(id)
    },
    [onSelect],
  )
  const options: FormRouteViewOptions = { quantity, profile, to }
  const same = live !== null && live.snapshot === pinned?.route.snapshot
  const controls = (
    <div className="flex flex-wrap items-center gap-2">
      <ToggleGroup type="single" variant="outline" size="sm" value={quantity} onValueChange={(v) => v && setChosen(v)} aria-label="Value on each pipe">
        {quantities.map((q) => (
          <ToggleGroupItem key={q.id} value={q.id}>
            {q.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <ToggleGroup type="single" variant="outline" size="sm" value={profile ? 'profile' : 'plan'} onValueChange={(v) => v && setProfile(v === 'profile')} aria-label="Drawing">
        <ToggleGroupItem value="plan">Plan</ToggleGroupItem>
        <ToggleGroupItem value="profile">Profile</ToggleGroupItem>
      </ToggleGroup>
    </div>
  )

  return (
    <section aria-label="Route" className="flex flex-col gap-3 rounded-md border p-3 text-xs" data-testid="form-route">
      <h3 className="text-sm font-semibold">Route</h3>
      <div className={pinned ? 'grid gap-3 lg:grid-cols-2' : ''}>
        <div className="flex min-w-0 flex-col gap-2" data-testid="form-route-live">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">Live</Badge>
            {live && <Snapshot revision={model.revision} digest={live.snapshot} />}
            {live && (
              <Button size="xs" variant="outline" disabled={same} title={same ? 'This result is already pinned' : 'Keep this result as it is while the model changes'} onClick={() => onPin({ route: live, model })}>
                <Pin data-icon="inline-start" />
                {pinned ? 'Pin this result instead' : 'Pin this result'}
              </Button>
            )}
            {live && selected && (
              <Button size="xs" variant="ghost" onClick={() => onShowInModel([selected])}>
                <Crosshair data-icon="inline-start" />
                Show in 3D model
              </Button>
            )}
          </div>
          {live && controls}
          {'refused' in read ? <p role="status">No live result: {read.refused}</p> : <FormRouteView route={read.route} {...options} selected={selected} onPick={pick} />}
        </div>
        {pinned && (
          <div className="flex min-w-0 flex-col gap-2 rounded-md border border-dashed bg-muted/30 p-2" data-testid="form-route-pinned">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">Pinned</Badge>
              <span>
                Pinned at revision {pinned.model.revision} · snapshot <span className="font-mono" title={pinned.route.snapshot}>{pinned.route.snapshot.slice(0, 23)}</span>
              </span>
              <Button size="xs" variant="ghost" onClick={() => onPin(null)}>
                <PinOff data-icon="inline-start" />
                Unpin
              </Button>
            </div>
            <p role="status" className="font-medium">
              {pinnedStanding(pinned, live)}
            </p>
            {!live && controls}
            <FormRouteView route={pinned.route} {...options} selected={selected} onPick={pick} />
          </div>
        )}
      </div>
    </section>
  )
}
