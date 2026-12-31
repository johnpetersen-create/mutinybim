/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { MutinyThemeProvider, useMutinyPortalContainer } from '@permitzip/bim-ui'
import { asElementId, type Command, type DrawingUnderlay } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { PortalContainerProvider } from '../src/ui/overlay-boundary'
import { CalibrateUnderlayDialog } from '../src/editor/spaces/CalibrateUnderlayDialog'

const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync' })
const digest = `sha256:${'f'.repeat(64)}`

const sampleUnderlay: DrawingUnderlay = {
  id: asElementId('underlay-stretched-ui'),
  kind: 'drawing_underlay',
  version: 1,
  authoredRev: {},
  levelId: asElementId('level-1'),
  source: {
    format: 'pdf',
    provider: 'demo',
    ref: 'stretched-plan',
    page: 1,
    name: 'Stretched plan.pdf',
    sourceDigest: digest,
  },
}

const verifiedPage = {
  value: {
    fileId: 'stretched-plan',
    name: 'Stretched plan.pdf',
    format: 'pdf' as const,
    width: 400,
    height: 300,
    page: 1,
    pageCount: 1,
    imageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    lineworkUrl: null,
  },
  digest,
}

function Subject({ submit }: { readonly submit: (cmd: Command, label: string) => string | null }) {
  const container = useMutinyPortalContainer()
  return (
    <PortalContainerProvider container={container}>
      <EditorHostProvider host={host}>
        <CalibrateUnderlayDialog
          open
          onOpenChange={jest.fn()}
          projectId="demo"
          underlay={sampleUnderlay}
          modelAt={{ x: 0, y: 0 }}
          submit={submit}
          verifiedPage={verifiedPage}
        />
      </EditorHostProvider>
    </PortalContainerProvider>
  )
}

function clickAt(img: HTMLElement, u: number, v: number) {
  Object.defineProperty(img, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 12, top: -100, width: 800, height: 600, right: 812, bottom: 500, x: 12, y: -100, toJSON: () => ({}) }),
  })
  fireEvent.click(img, { clientX: 12 + u * 800, clientY: -100 + v * 600 })
}

it.each(['light', 'dark'] as const)('submits stretched X/Y calibration with optional diagonal check in %s theme', (colorScheme) => {
  const submit = jest.fn(() => null)
  render(
    <MutinyThemeProvider colorScheme={colorScheme} data-testid="cal-theme">
      <Subject submit={submit} />
    </MutinyThemeProvider>,
  )
  expect(screen.getByTestId('cal-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)

  // Switch to the Stretched scan (X & Y) tab (Radix Tabs trigger responds to pointerDown/mouseDown + click)
  const stretchedTab = screen.getByTestId('calibrate-tab-stretched')
  fireEvent.mouseDown(stretchedTab)
  fireEvent.click(stretchedTab)

  const img = screen.getByTestId('calibrate-stretched-page')
  // The markers must follow the full page, even if only the bottom of a tall scan is visible.
  const frame = img.parentElement
  expect(frame?.querySelector('svg')).toHaveAttribute('viewBox', '0 0 400 300')
  expect(frame?.parentElement).toHaveClass('overflow-auto')
  expect(frame).not.toHaveClass('overflow-auto')
  // X points: (0, 0) -> (100, 0) in bottom-left page coords (u=0..0.25, v=1)
  clickAt(img, 0, 1)
  clickAt(img, 0.25, 1)
  // Auto-advances to Y axis: (0, 0) -> (0, 100) (u=0, v=1 -> v=2/3)
  clickAt(img, 0, 1)
  clickAt(img, 0, 2 / 3)

  fireEvent.change(screen.getByTestId('calibrate-distance-x'), { target: { value: '10 m' } })
  fireEvent.change(screen.getByTestId('calibrate-distance-y'), { target: { value: '10.4 m' } })

  expect(screen.getByTestId('calibrate-stretched-preview')).toHaveTextContent('+4.00% Y')

  // Enable diagonal check and enter a disagreeing distance -> save must disable with refusal message
  fireEvent.click(screen.getByTestId('calibrate-pick-diag'))
  clickAt(img, 0, 1)
  clickAt(img, 0.25, 2 / 3)
  fireEvent.change(screen.getByTestId('calibrate-distance-diag'), { target: { value: '14.0 m' } })
  fireEvent.change(screen.getByTestId('calibrate-diag-tolerance'), { target: { value: '5' } })
  expect(screen.getByTestId('calibrate-save')).toBeDisabled()
  expect(screen.getByTestId('calibrate-reason')).toHaveTextContent(/diagonal check gives/i)

  // Fix diagonal distance to match hypot(10000, 10400) ~= 14.428 m -> save enabled & submits exact command
  fireEvent.change(screen.getByTestId('calibrate-distance-diag'), { target: { value: '14.428 m' } })
  expect(screen.getByTestId('calibrate-save')).toBeEnabled()
  fireEvent.click(screen.getByTestId('calibrate-save'))

  expect(submit).toHaveBeenCalledTimes(1)
  const [cmd] = submit.mock.calls[0] as unknown as [Extract<Command, { type: 'calibrate_underlay' }>]
  expect(cmd.type).toBe('calibrate_underlay')
  expect(cmd.calibration.method).toBe('two_points')
  if (cmd.calibration.method === 'two_points') {
    expect(cmd.calibration.distanceMm).toBeCloseTo(10_000, 3)
    expect(cmd.calibration.calibrationY?.distanceMm).toBeCloseTo(10_400, 3)
    expect(cmd.calibration.diagonal?.distanceMm).toBeCloseTo(14_428, 3)
  }
})

it.each(['light', 'dark'] as const)('defines a named scale region and refuses an impossible scale in %s theme', (colorScheme) => {
  const calibratedUnderlay: DrawingUnderlay = {
    ...sampleUnderlay,
    calibration: {
      sourceOrigin: { x: 0, y: 0 },
      modelOrigin: { x: 0, y: 0 },
      mmPerUnit: 100,
      rotationDeg: 0,
      method: 'two_points',
    },
  }
  const submit = jest.fn(() => null)
  function CalibratedSubject() {
    const container = useMutinyPortalContainer()
    return (
      <PortalContainerProvider container={container}>
        <EditorHostProvider host={host}>
          <CalibrateUnderlayDialog
            open
            onOpenChange={jest.fn()}
            projectId="demo"
            underlay={calibratedUnderlay}
            modelAt={{ x: 0, y: 0 }}
            submit={submit}
            verifiedPage={verifiedPage}
          />
        </EditorHostProvider>
      </PortalContainerProvider>
    )
  }
  render(
    <MutinyThemeProvider colorScheme={colorScheme} data-testid="cal-regions-theme">
      <CalibratedSubject />
    </MutinyThemeProvider>,
  )
  expect(screen.getByTestId('cal-regions-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)

  const regionsTab = screen.getByTestId('calibrate-tab-regions')
  fireEvent.mouseDown(regionsTab)
  fireEvent.click(regionsTab)

  const img = screen.getByTestId('calibrate-regions-page')
  // Pick region rect: (200, 150) -> (380, 270) (u=0.5..0.95, v=0.5..0.1)
  clickAt(img, 0.5, 0.5)
  clickAt(img, 0.95, 0.1)
  // Auto-advances to X ref: (220, 180) -> (270, 180) (50 pt span; u=0.55..0.675, v=0.4)
  clickAt(img, 0.55, 0.4)
  clickAt(img, 0.675, 0.4)

  fireEvent.change(screen.getByTestId('dialog-region-name'), { target: { value: 'Detail 3' } })
  // Impossible scale: 1 mm over 50 pt -> ~1:0.06 (< 1:1)
  fireEvent.change(screen.getByTestId('dialog-region-distance-x'), { target: { value: '1 mm' } })
  expect(screen.getByTestId('calibrate-save')).toBeDisabled()
  expect(screen.getByTestId('calibrate-reason')).toHaveTextContent(/which no drawing uses/i)

  // Valid scale: 1 m over 50 pt -> 20 mm/pt (1:57)
  fireEvent.change(screen.getByTestId('dialog-region-distance-x'), { target: { value: '1 m' } })
  expect(screen.getByTestId('dialog-region-scale-preview')).toHaveTextContent('1:57')
  expect(screen.getByTestId('calibrate-save')).toBeEnabled()
  fireEvent.click(screen.getByTestId('calibrate-save'))

  expect(submit).toHaveBeenCalledTimes(1)
  const [cmd] = submit.mock.calls[0] as unknown as [Extract<Command, { type: 'calibrate_reference_region' }>]
  expect(cmd.type).toBe('calibrate_reference_region')
  expect(cmd.name).toBe('Detail 3')
  expect(cmd.distanceMm).toBeCloseTo(1000, 3)
  expect(cmd.rect.min.x).toBeCloseTo(200, 1)
  expect(cmd.rect.max.x).toBeCloseTo(380, 1)
})
