'use client'

import { useEffect, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@permitzip/bim-ui'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { cn } from '../../ui/cn'
import type { ArmReading } from './drive-stress'

/** Colors the arm of what someone drives by the stress in it, and says the numbers. Nothing shows while they drive something with no arm. */
export function WalkStressPanel({ viewer }: { readonly viewer: ModelViewer3D }) {
  const [reading, setReading] = useState<ArmReading | null>(null)
  useEffect(() => {
    if (!viewer.setDrivePaint) return
    let current = true
    // Fetched once someone is on their feet. Without it a machine is plain steel.
    void import('./drive-stress').then(({ paintStress }) => { if (current) viewer.setDrivePaint(paintStress(setReading)) }).catch(() => undefined)
    return () => {
      current = false
      viewer.setDrivePaint(null)
    }
  }, [viewer])
  if (!reading) return null

  const { key, caveat, none, links, rams } = reading
  return (
    <Card className="w-72 shrink-0 gap-2 p-3" role="region" aria-label="Arm stress" data-testid="walk-stress">
      <CardHeader className="flex-row items-baseline justify-between gap-2">
        <CardTitle className="text-sm">Arm stress</CardTitle>
        <span className="text-xs text-(--mutiny-muted)">Not a rating</span>
      </CardHeader>
      <CardContent className="gap-2">
        {none !== null && <p role="status">{none}</p>}
        {links.map(({ name, peak, share, where, color }) => (
          <div key={name} className="flex items-center gap-2" data-testid="walk-stress-link">
            <span className="h-8 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2"><span>{name}</span><strong className="text-lg leading-none tabular-nums">{peak}</strong></div>
              <div className="flex justify-between gap-2 text-xs text-(--mutiny-muted)"><span className="truncate">{where}</span><span className="shrink-0 tabular-nums">{share}</span></div>
            </div>
          </div>
        ))}
        {rams.length > 0 && (
          <table className="w-full text-xs tabular-nums">
            <tbody>
              {rams.map(({ name, force, oil }) => (
                <tr key={name}><th scope="row" className="py-0.5 text-left font-normal text-(--mutiny-muted)">{name}</th><td className="py-0.5 text-right">{force}</td><td className="w-20 py-0.5 text-right text-(--mutiny-muted)">{oil}</td></tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="text-xs text-(--mutiny-muted)" data-testid="walk-stress-key">
          <div className="h-2 rounded-full" style={{ backgroundImage: key.gradient }} />
          <div className="relative mt-0.5 h-4 tabular-nums">
            {key.ticks.map((tick, i) => {
              const [first, last] = [i === 0, i === key.ticks.length - 1]
              return <span key={tick} className={cn('absolute', !first && !last && '-translate-x-1/2')} style={last ? { right: 0 } : { left: `${(i * 100) / (key.ticks.length - 1)}%` }}>{tick}{first && ' MPa'}</span>
            })}
          </div>
          <p>{key.steel}</p>
        </div>
        <p className="border-t border-(--mutiny-border) pt-2 text-xs text-(--mutiny-muted)" data-testid="walk-stress-caveat">{caveat}</p>
      </CardContent>
    </Card>
  )
}
