/**
 * @jest-environment jsdom
 *
 * Tests 2D schematic stacked-run offset UI controls in ViewPropertiesPanel &
 * ViewTemplateSection (issue #1060).
 */
import { useRef, useState } from 'react'
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  DEFAULT_SETTINGS,
  asRevision,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type ViewElement,
} from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import { ViewPropertiesPanel } from '../src/editor/views-sheets/ViewPropertiesPanel'
import { extractTemplatePropsFromView } from '../src/editor/views-sheets/ViewTemplateSection'

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = jest.fn()
  if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = jest.fn()
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!HTMLElement.prototype.hasPointerCapture) HTMLElement.prototype.hasPointerCapture = () => false
  HTMLElement.prototype.setPointerCapture = () => undefined
  HTMLElement.prototype.releasePointerCapture = () => undefined
})

function seedModel(viewType: 'floor_plan' | 'ceiling_plan' = 'floor_plan', extraProps: Record<string, unknown> = {}): ModelState {
  let m: ModelState = {
    modelId: 'stacked-ui-test',
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  }
  const run = (cmd: Command) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(m, cmd))
    if (!res.ok) throw new Error(res.error.message)
    m = { ...res.model, revision: asRevision(m.revision + 1) }
  }
  run({ type: 'create_level', levelId: 'lvl-1', name: 'Level 1', elevationMm: 0 })
  run({
    type: 'create_view',
    viewId: 'v-plan',
    name: 'Level 1 Plan',
    viewType,
    crop: { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } },
    props: { level: 'Level 1', scale: 48, detailLevel: 'medium', ...extraProps },
  })
  return m
}

function renderPanel(initialModel: ModelState) {
  let latest = initialModel
  const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  function Harness() {
    const [model, setModel] = useState(initialModel)
    const ref = useRef(initialModel)
    const submit = (cmd: Command): string | null => {
      const res = withUpgradePolicy(() => true, () => executeCommand(ref.current, cmd))
      if (!res.ok) return res.error.message
      const next: ModelState = { ...res.model, revision: asRevision(ref.current.revision + 1) }
      ref.current = next
      latest = next
      setModel(next)
      return null
    }
    return (
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <ViewPropertiesPanel
            view={model.elements['v-plan'] as ViewElement}
            canEdit
            blockedReason="Read-only"
            submit={submit}
            references={[]}
            display="drawing"
            onDisplay={jest.fn()}
            onRename={jest.fn()}
            elements={model.elements}
          />
        </TooltipProvider>
      </EditorHostProvider>
    )
  }
  render(<Harness />)
  return { getModel: () => latest }
}

describe('ViewPropertiesPanel stacked-run schematic controls (#1060)', () => {
  test('renders offsetStackedRuns on by default for floor plans, toggles callout tag, and hides sub-controls when unchecked', async () => {
    const { getModel } = renderPanel(seedModel('floor_plan'))
    const offsetCb = screen.getByTestId('vp-offset-stacked-runs')
    expect(offsetCb).toHaveAttribute('data-state', 'checked')
    expect(screen.getByTestId('vp-stacked-run-spacing')).toBeInTheDocument()

    const calloutCb = screen.getByTestId('vp-stacked-run-callout')
    expect(calloutCb).toHaveAttribute('data-state', 'unchecked')
    fireEvent.click(calloutCb)
    await waitFor(() => {
      const v = getModel().elements['v-plan'] as ViewElement
      expect(v.props?.stackedRunCallout).toBe(true)
    })

    // Unchecking offsetStackedRuns hides spacing & callout sub-controls and writes false.
    fireEvent.click(offsetCb)
    await waitFor(() => {
      const v = getModel().elements['v-plan'] as ViewElement
      expect(v.props?.offsetStackedRuns).toBe(false)
    })
    expect(screen.queryByTestId('vp-stacked-run-spacing')).not.toBeInTheDocument()
  })

  test('defaults unchecked on ceiling plans and enables cleanly when clicked', async () => {
    const { getModel } = renderPanel(seedModel('ceiling_plan'))
    const offsetCb = screen.getByTestId('vp-offset-stacked-runs')
    expect(offsetCb).toHaveAttribute('data-state', 'unchecked')
    expect(screen.queryByTestId('vp-stacked-run-spacing')).not.toBeInTheDocument()

    fireEvent.click(offsetCb)
    await waitFor(() => {
      const v = getModel().elements['v-plan'] as ViewElement
      expect(v.props?.offsetStackedRuns).toBe(true)
    })
    expect(screen.getByTestId('vp-stacked-run-spacing')).toBeInTheDocument()
  })

  test('displays non-default preset (1.8 mm) and custom script-set spacing (2.5 mm) accurately without falling back to 1.6 mm', () => {
    const { unmount } = render(<></>)
    unmount()
    renderPanel(seedModel('floor_plan', { stackedRunSpacingMm: 1.8 }))
    expect(screen.getByTestId('vp-stacked-run-spacing')).toHaveTextContent('1.8 mm (medium)')
  })

  test('displays custom script-set stackedRunSpacingMm accurately in the Select trigger', () => {
    renderPanel(seedModel('floor_plan', { stackedRunSpacingMm: 2.5 }))
    expect(screen.getByTestId('vp-stacked-run-spacing')).toHaveTextContent('2.5 mm (custom)')
  })

  test('extractTemplatePropsFromView captures stackedRunSpacingMm and stackedRunCallout under detail_level lock', () => {
    const extracted = extractTemplatePropsFromView(
      {
        level: 'Level 1',
        detailLevel: 'medium',
        offsetStackedRuns: true,
        stackedRunSpacingMm: 2.2,
        stackedRunCallout: true,
      },
      ['detail_level'],
    )
    expect(extracted).toMatchObject({
      detailLevel: 'medium',
      offsetStackedRuns: true,
      stackedRunSpacingMm: 2.2,
      stackedRunCallout: true,
    })
  })
})
