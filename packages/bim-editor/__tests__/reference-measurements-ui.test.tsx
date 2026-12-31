/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MutinyThemeProvider, useMutinyPortalContainer } from '@permitzip/bim-ui'
import { asElementId, type Command, type DrawingUnderlay } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { PortalContainerProvider } from '../src/ui/overlay-boundary'
import { ReferenceMeasurements } from '../src/editor/spaces/ReferenceMeasurements'

const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync' })
const digest = `sha256:${'a'.repeat(64)}`

function makeUnderlay(overrides: Partial<DrawingUnderlay> = {}): DrawingUnderlay {
  return {
    id: asElementId('underlay-takeoff-ui'),
    kind: 'drawing_underlay',
    version: 1,
    authoredRev: {},
    levelId: asElementId('level-1'),
    source: {
      format: 'pdf',
      provider: 'example.synthetic',
      ref: 'mixed-plan',
      page: 1,
      name: 'Mixed Plan & Detail.pdf',
      sourceDigest: digest,
    },
    calibration: {
      sourceOrigin: { x: 20, y: 10 },
      modelOrigin: { x: 0, y: 0 },
      mmPerUnit: 100,
      rotationDeg: 0,
      method: 'two_points',
    },
    vectors: {
      layers: [{ name: 'A-PLAN' }],
      segments: [
        [0, 0, 320, 0, 0],
        [320, 0, 320, 160, 0],
        [320, 160, 0, 160, 0],
        [0, 160, 0, 0, 0],
      ],
      texts: [{ x: 20, y: 145, text: 'PLAN + DETAIL 3', height: 5, layerIndex: 0 }],
      bounds: { minX: 0, minY: 0, maxX: 320, maxY: 160 },
    },
    referenceRegions: [
      {
        id: 'detail-3',
        name: 'Detail 3',
        rect: { min: { x: 200, y: 10 }, max: { x: 310, y: 140 } },
        a: { x: 215, y: 22 },
        b: { x: 265, y: 22 },
        distanceMm: 1000,
        mmPerUnit: 20,
      },
    ],
    ...overrides,
  }
}

function Subject({
  underlay,
  submit,
}: {
  readonly underlay: DrawingUnderlay
  readonly submit: (cmd: Command, label?: string) => string | null
}) {
  const container = useMutinyPortalContainer()
  return (
    <PortalContainerProvider container={container}>
      <EditorHostProvider host={host}>
        <ReferenceMeasurements projectId="demo" underlay={underlay} submit={submit} editBlocked={null} />
      </EditorHostProvider>
    </PortalContainerProvider>
  )
}

function addPointByInputs(x: number, y: number) {
  fireEvent.change(screen.getByLabelText('Page x in points'), { target: { value: String(x) } })
  fireEvent.change(screen.getByLabelText('Page y in points from bottom'), { target: { value: String(y) } })
  fireEvent.click(screen.getByRole('button', { name: 'Add page point' }))
}

function addRectPoints(x0: number, y0: number, x1: number, y1: number) {
  addPointByInputs(x0, y0)
  addPointByInputs(x1, y0)
  addPointByInputs(x1, y1)
  addPointByInputs(x0, y1)
}

describe('ReferenceMeasurements UI: named mixed-scale regions & area deductions', () => {
  it.each(['light', 'dark'] as const)(
    'draws extra outlines and holes/deductions, previews gross/deducted/net area, and submits record_reference_measurement in %s theme',
    async (colorScheme) => {
      const submit = jest.fn(() => null)
      const underlay = makeUnderlay({ referenceRegions: [] })
      render(
        <MutinyThemeProvider colorScheme={colorScheme} data-testid="rm-deductions-theme">
          <Subject underlay={underlay} submit={submit} />
        </MutinyThemeProvider>,
      )
      expect(screen.getByTestId('rm-deductions-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)

      await waitFor(() => expect(screen.getByTestId('reference-measurement-canvas')).toBeTruthy())

      // Switch to Area mode
      fireEvent.change(screen.getByTestId('measurement-kind-select'), { target: { value: 'area' } })
      expect(screen.getByTestId('area-rings-toolbar')).toBeTruthy()

      // Outline 1: West wing 120 x 100 pt @ 100 mm/pt = 120 m²
      addRectPoints(20, 20, 140, 120)

      // Add extra outline (Outline 2): East wing 100 x 80 pt @ 100 mm/pt = 80 m²
      fireEvent.click(screen.getByTestId('add-area-outline'))
      addRectPoints(160, 20, 260, 100)

      // Add hole/deduction (Hole 1): Shaft 20 x 30 pt inside West wing = 6 m²
      fireEvent.click(screen.getByTestId('add-area-deduction'))
      addRectPoints(40, 40, 60, 70)

      // Net = 120 + 80 - 6 = 194 m²
      expect(screen.getByTestId('reference-measurement-preview')).toHaveTextContent(/Net\s+194/)
      expect(screen.getByTestId('reference-area-breakdown')).toHaveTextContent(/Gross\s+200/)
      expect(screen.getByTestId('reference-area-breakdown')).toHaveTextContent(/Deducted\s+6/)

      // Verify both outer polygons and deduction polygon are drawn distinctly on the SVG canvas
      const canvas = screen.getByTestId('reference-measurement-canvas')
      expect(canvas.querySelectorAll('[data-ring-kind="outline"] polygon')).toHaveLength(2)
      expect(canvas.querySelectorAll('[data-ring-kind="deduction"] polygon')).toHaveLength(1)

      // Adding a hole outside all outlines must show the kernel refusal and disable Record
      fireEvent.click(screen.getByTestId('add-area-deduction'))
      addRectPoints(270, 20, 290, 40)
      expect(screen.getByTestId('reference-measurement-preview')).toHaveTextContent(/not wholly inside one outline/i)
      fireEvent.change(screen.getByLabelText('Measurement name'), { target: { value: 'Floor plate less shaft' } })
      expect(screen.getByTestId('record-reference-measurement')).toBeDisabled()

      // Remove the invalid 2nd hole -> valid again -> submit!
      fireEvent.click(screen.getByTestId('remove-deduction-1'))
      expect(screen.getByTestId('record-reference-measurement')).toBeEnabled()
      fireEvent.click(screen.getByTestId('record-reference-measurement'))

      await waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
      const [cmd] = submit.mock.calls[0] as unknown as [Extract<Command, { type: 'record_reference_measurement' }>]
      expect(cmd.type).toBe('record_reference_measurement')
      expect(cmd.kind).toBe('area')
      expect(cmd.label).toBe('Floor plate less shaft')
      expect(cmd.expectedMmPerUnit).toBe(100)
      expect(cmd.outlines).toHaveLength(2)
      expect(cmd.deductions).toHaveLength(1)
      expect(cmd).not.toHaveProperty('points')
    },
  )

  it.each(['light', 'dark'] as const)(
    'displays labeled scale regions, refuses straddling measurements, validates impossible region scales, and records at region scale in %s theme',
    async (colorScheme) => {
      const submit = jest.fn(() => null)
      const underlay = makeUnderlay()
      render(
        <MutinyThemeProvider colorScheme={colorScheme} data-testid="rm-regions-theme">
          <Subject underlay={underlay} submit={submit} />
        </MutinyThemeProvider>,
      )
      expect(screen.getByTestId('rm-regions-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)

      await waitFor(() => expect(screen.getByTestId('reference-measurement-canvas')).toBeTruthy())

      // Existing region overlay with label is rendered on canvas
      const canvas = screen.getByTestId('reference-measurement-canvas')
      const regionGroup = canvas.querySelector('[data-region-id="detail-3"]')
      expect(regionGroup).not.toBeNull()
      expect(regionGroup?.textContent).toContain('Detail 3 · 1:57')

      // Open Add scale region form and test impossible-scale refusal
      fireEvent.click(screen.getByTestId('reference-toggle-region-form'))
      fireEvent.change(screen.getByLabelText('Region name'), { target: { value: 'Detail 5' } })
      fireEvent.change(screen.getByLabelText('Region min X'), { target: { value: '10' } })
      fireEvent.change(screen.getByLabelText('Region min Y'), { target: { value: '10' } })
      fireEvent.change(screen.getByLabelText('Region max X'), { target: { value: '120' } })
      fireEvent.change(screen.getByLabelText('Region max Y'), { target: { value: '120' } })
      fireEvent.change(screen.getByLabelText('Region X point A x'), { target: { value: '20' } })
      fireEvent.change(screen.getByLabelText('Region X point A y'), { target: { value: '20' } })
      fireEvent.change(screen.getByLabelText('Region X point B x'), { target: { value: '70' } })
      fireEvent.change(screen.getByLabelText('Region X point B y'), { target: { value: '20' } })
      fireEvent.change(screen.getByLabelText('Region X real distance'), { target: { value: '1 mm' } })

      expect(screen.getByTestId('region-validation-error')).toHaveTextContent(/which no drawing uses/i)
      expect(screen.getByTestId('save-scale-region')).toBeDisabled()

      // Fix distance to valid 2 m (40 mm/pt -> 1:113) and save
      fireEvent.change(screen.getByLabelText('Region X real distance'), { target: { value: '2 m' } })
      expect(screen.getByTestId('region-scale-preview')).toHaveTextContent('1:113')
      expect(screen.getByTestId('save-scale-region')).toBeEnabled()
      fireEvent.click(screen.getByTestId('save-scale-region'))

      await waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
      const [regionCmd] = submit.mock.calls[0] as unknown as [Extract<Command, { type: 'calibrate_reference_region' }>]
      expect(regionCmd.type).toBe('calibrate_reference_region')
      expect(regionCmd.name).toBe('Detail 5')
      expect(regionCmd.distanceMm).toBeCloseTo(2000, 3)

      // Measure a length straddling Detail 3's edge -> refused!
      fireEvent.change(screen.getByTestId('measurement-kind-select'), { target: { value: 'length' } })
      fireEvent.change(screen.getByLabelText('Measurement name'), { target: { value: 'Bad span' } })
      addPointByInputs(150, 60)
      addPointByInputs(250, 60)
      expect(screen.getByTestId('reference-measurement-preview')).toHaveTextContent(/crosses the edge of Detail 3/i)
      expect(screen.getByTestId('record-reference-measurement')).toBeDisabled()

      // Reset and measure wholly inside Detail 3 -> uses Detail 3's 20 mm/pt scale!
      fireEvent.change(screen.getByTestId('measurement-kind-select'), { target: { value: 'length' } })
      fireEvent.change(screen.getByLabelText('Measurement name'), { target: { value: 'Shaft S1 width' } })
      addPointByInputs(215, 40)
      addPointByInputs(285, 40)
      expect(screen.getByTestId('active-region-badge')).toHaveTextContent(/Using Detail 3 \(1:57\)/)
      expect(screen.getByTestId('record-reference-measurement')).toBeEnabled()
      fireEvent.click(screen.getByTestId('record-reference-measurement'))

      await waitFor(() => expect(submit).toHaveBeenCalledTimes(2))
      const [measCmd] = submit.mock.calls[1] as unknown as [Extract<Command, { type: 'record_reference_measurement' }>]
      expect(measCmd.type).toBe('record_reference_measurement')
      expect(measCmd.expectedMmPerUnit).toBe(20)
      expect(measCmd.label).toBe('Shaft S1 width')
    },
  )
})
