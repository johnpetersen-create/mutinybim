/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { Pencil } from 'lucide-react'
import { toast } from 'sonner'
import type { Level, ViewElement } from '@permitzip/bim-kernel'
import { backgroundCutFor } from '../src/contracts/building-model/view-background-request'
import { Ribbon } from '../src/editor/ribbon/Ribbon'
import { TooltipProvider } from '../src/ui/tooltip'

jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), {
    info: jest.fn(),
    error: jest.fn(),
    success: jest.fn(),
    warning: jest.fn(),
  }),
}))

const FT = 304.8

describe('RCP backgroundCutFor & non-silent disabled Ribbon commands', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('computes next-story top height and 9 ft default cut + underlayBelow for ceiling plans', () => {
    const levels: Level[] = [
      { id: 'l1' as Level['id'], kind: 'level', version: 1, authoredRev: {}, name: 'FIRST FLOOR', elevationMm: 0, buildingStory: true },
      { id: 'l2' as Level['id'], kind: 'level', version: 1, authoredRev: {}, name: 'SECOND FLOOR', elevationMm: 9.6 * FT, buildingStory: true },
    ]
    const rcp: ViewElement = {
      id: 'v-rcp' as ViewElement['id'],
      kind: 'view',
      version: 1,
      authoredRev: {},
      name: 'Lighting RCP',
      viewType: 'ceiling_plan',
      cropMin: { x: 0, y: 0 },
      cropMax: { x: 10000, y: 10000 },
      props: { level: 'FIRST FLOOR', viewTopRef: 'level_above', viewTopMm: 0, showFloorUnderlay: true },
    }
    const cut = backgroundCutFor(rcp, levels)
    expect(cut?.kind).toBe('plan')
    if (cut?.kind !== 'plan') return
    expect(cut.lookingUp).toBe(true)
    expect(cut.underlayBelow).toBe(true)
    expect(cut.cutHeightMm).toBeCloseTo(2743.2, 1)
    expect(cut.topAboveLevelMm).toBeCloseTo(9.6 * FT, 1)
  })

  it('shows a toast explaining why when clicking a disabled ribbon command (never silent)', () => {
    const reason = 'Marker sketches review markups directly on sheets. Open a sheet (or exit in-place view editing) to redline it.'
    const run = jest.fn()
    render(
      <TooltipProvider>
        <Ribbon
          tabs={[
            {
              id: 'annotate',
              label: 'Annotate',
              groups: [
                {
                  id: 'review',
                  label: 'Review',
                  commands: [
                    {
                      id: 'markup',
                      label: 'Marker',
                      description: 'Sketch review markups on sheets',
                      icon: Pencil,
                      disabledReason: reason,
                      run,
                      testId: 'ribbon-marker',
                    },
                  ],
                },
              ],
            },
          ]}
          value="annotate"
          onValueChange={() => {}}
        />
      </TooltipProvider>,
    )

    const btn = screen.getByTestId('ribbon-marker')
    expect(btn).toBeDisabled()
    fireEvent.click(btn.parentElement!)
    expect(run).not.toHaveBeenCalled()
    expect(toast.info).toHaveBeenCalledWith(reason)
  })
})
