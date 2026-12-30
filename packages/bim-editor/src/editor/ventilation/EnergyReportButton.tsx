// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react'
import ChartColumn from 'lucide-react/icons/chart-column'
import type { ModelState } from '@permitzip/bim-kernel'
import { Button } from '@permitzip/bim-ui'
import { clientOnly } from '@permitzip/bim-editor/client-only'

const Report = clientOnly(() => import('./ScenarioComparePanel').then(m => m.ModelEnergyReport), {
  loading: () => <span role="status">Loading…</span>,
})

/** Keep the scenario engine off the model-open path. */
export function EnergyReportButton({ model, projectName }: { model: ModelState | null; projectName: string }) {
  const [open, setOpen] = useState(false)
  return <>
    <Button variant="ghost" size="sm" data-testid="model-energy-report" aria-label="Energy report"
      title="Present energy report" disabled={!model} onClick={() => setOpen(true)} className="mx-1 px-2 text-xs">
      <ChartColumn /><span className="hidden lg:inline">Energy report</span>
    </Button>
    {open && model && <Report model={model} projectName={projectName} onClose={() => setOpen(false)} />}
  </>
}
