/**
 * @jest-environment jsdom
 *
 * Tests Issue #1057 View Template direct property editing & non-destructive Detach UI flows:
 * - Direct editing of detailLevel and other locked props inside ManageViewTemplatesDialog
 *   commits update_view_template with updated props and updates all bound views live
 * - Clicking "Edit template" on any locked-group notice jumps straight to that focusGroup
 * - Non-destructive "Detach from this view" preserves resolved template settings on the view
 */
import { useRef, useState } from 'react'
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  DEFAULT_SETTINGS,
  asRevision,
  executeCommand,
  resolveViewProps,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type ViewElement,
  type ViewTemplateElement,
} from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import { ViewPropertiesPanel } from '../src/editor/views-sheets/ViewPropertiesPanel'

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = jest.fn()
  }
  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = jest.fn()
  }
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false
  }
  if (!HTMLElement.prototype.hasPointerCapture) {
    HTMLElement.prototype.hasPointerCapture = () => false
  }
  HTMLElement.prototype.setPointerCapture = () => undefined
  HTMLElement.prototype.releasePointerCapture = () => undefined
})

function emptyModel(modelId = 'vt-wave6-ui-test'): ModelState {
  return {
    modelId,
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  }
}

function runCmds(initial: ModelState, cmds: readonly Command[]): ModelState {
  return withUpgradePolicy(
    () => true,
    () => {
      let cur = initial
      for (const cmd of cmds) {
        const res = executeCommand(cur, cmd)
        if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.message}`)
        cur = { ...res.model, revision: asRevision(cur.revision + 1) }
      }
      return cur
    },
  )
}

function makeModelWithBoundViews(): ModelState {
  return runCmds(emptyModel(), [
    { type: 'create_level', levelId: 'lvl-1', name: 'Level 1', elevationMm: 0 },
    { type: 'create_level', levelId: 'lvl-2', name: 'Level 2', elevationMm: 3658 },
    {
      type: 'create_view_template',
      viewTemplateId: 'vt-mech',
      name: 'Mech — HVAC Plan',
      description: 'Locks detail level, visual style, discipline, view range, category overrides, and annotations.',
      viewTypes: ['floor_plan'],
      locks: ['detail_level', 'visual_style', 'discipline', 'view_range', 'category_overrides', 'annotations'],
      props: {
        detailLevel: 'medium',
        scale: 48,
        visualStyle: 'hidden_line',
        showHiddenLines: false,
        discipline: 'mechanical',
        browserGroup: 'HVAC',
        viewTopRef: 'level_above',
        cutHeightMm: 1524,
        viewBottomMm: 0,
        categoryOverrides: { pipe: { visible: false } },
        hiddenDraftingCategories: ['tags'],
        hideDeviceMarks: true,
        showClearanceLabels: false,
      },
    },
    {
      type: 'create_view',
      viewId: 'v-plan-1',
      name: 'Level 1 — HVAC',
      viewType: 'floor_plan',
      props: {
        level: 'Level 1',
        viewTemplateId: 'vt-mech',
        discipline: 'architecture',
        detailLevel: 'coarse',
        scale: 96,
        viewTopMm: 2100,
        hideDeviceMarks: false,
      },
    },
    {
      type: 'create_view',
      viewId: 'v-plan-2',
      name: 'Level 2 — HVAC',
      viewType: 'floor_plan',
      props: {
        level: 'Level 2',
        viewTemplateId: 'vt-mech',
        discipline: 'architecture',
        detailLevel: 'coarse',
      },
    },
  ])
}

interface HarnessResult {
  readonly commands: Command[]
  readonly getModel: () => ModelState
}

function renderPanel(initialModel: ModelState, viewId = 'v-plan-1'): HarnessResult {
  const commands: Command[] = []
  let latestModel = initialModel
  const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })

  function LiveHarness() {
    const [model, setModel] = useState<ModelState>(initialModel)
    const modelRef = useRef<ModelState>(initialModel)

    const submit = (cmd: Command): string | null => {
      commands.push(cmd)
      const res = withUpgradePolicy(() => true, () => executeCommand(modelRef.current, cmd))
      if (!res.ok) return res.error.message
      const next: ModelState = { ...res.model, revision: asRevision(modelRef.current.revision + 1) }
      modelRef.current = next
      latestModel = next
      setModel(next)
      return null
    }

    const view = model.elements[viewId] as ViewElement
    return (
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <ViewPropertiesPanel
            view={view}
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

  render(<LiveHarness />)
  return { commands, getModel: () => latestModel }
}

describe('View Templates direct property editing & non-destructive Detach (#1057)', () => {
  test('edits detailLevel and other locked template props directly in ManageViewTemplatesDialog and updates all bound views live', async () => {
    const { commands, getModel } = renderPanel(makeModelWithBoundViews())

    // Jump directly from the locked detail_level notice ("Edit template")
    const detailEditBtn = screen.getByTestId('vp-lock-notice-edit-detail_level')
    expect(detailEditBtn).toHaveTextContent('Edit template')
    fireEvent.click(detailEditBtn)

    expect(await screen.findByTestId('manage-view-templates-dialog')).toBeInTheDocument()

    // detail_level group is focused and expanded automatically
    const detailGroup = screen.getByTestId('vt-prop-group-detail_level')
    expect(detailGroup).toHaveAttribute('data-focused', 'true')
    expect(detailGroup).toHaveAttribute('data-open', 'true')

    // Save button starts disabled until a draft edit is made
    expect(screen.getByTestId('vt-manage-save')).toBeDisabled()

    // Change detailLevel directly from Medium -> Fine
    fireEvent.click(screen.getByTestId('vt-prop-detail-level-fine'))
    expect(screen.getByTestId('vt-manage-save')).toBeEnabled()

    // Also expand visual_style and toggle Show hidden lines on
    fireEvent.click(screen.getByTestId('vt-prop-group-toggle-visual_style'))
    expect(screen.getByTestId('vt-prop-group-visual_style')).toHaveAttribute('data-open', 'true')
    fireEvent.click(screen.getByTestId('vt-prop-hidden-lines'))

    // Also expand annotations and toggle hideDeviceMarks off
    fireEvent.click(screen.getByTestId('vt-prop-group-toggle-annotations'))
    fireEvent.click(screen.getByTestId('vt-prop-hide-device-marks'))
    fireEvent.click(screen.getByTestId('vt-prop-clearance-outlines'))
    expect(screen.getByTestId('vt-prop-clearance-labels')).toBeDisabled()

    // Also expand discipline and update Project Browser group
    fireEvent.click(screen.getByTestId('vt-prop-group-toggle-discipline'))
    fireEvent.change(screen.getByTestId('vt-prop-browser-group'), {
      target: { value: 'Mechanical Plans' },
    })

    // Save changes -> commits update_view_template with updated props
    fireEvent.click(screen.getByTestId('vt-manage-save'))

    await waitFor(() => {
      expect(screen.getByTestId('vt-manage-status')).toHaveTextContent(/Saved "Mech — HVAC Plan"/i)
    })

    const updateCmd = commands.find((c) => c.type === 'update_view_template')
    expect(updateCmd).toBeDefined()
    if (updateCmd && updateCmd.type === 'update_view_template') {
      expect(updateCmd.props?.detailLevel).toBe('fine')
      expect(updateCmd.props?.showHiddenLines).toBe(true)
      expect(updateCmd.props?.hideDeviceMarks).toBe(false)
      expect(updateCmd.props?.showClearanceOutlines).toBe(false)
      expect(updateCmd.props?.browserGroup).toBe('Mechanical Plans')
    }

    // Verify template and EVERY bound view resolve the new properties live
    const model = getModel()
    const tpl = model.elements['vt-mech'] as ViewTemplateElement
    expect(tpl.props.detailLevel).toBe('fine')
    expect(tpl.props.showHiddenLines).toBe(true)
    expect(tpl.props.hideDeviceMarks).toBe(false)
    expect(tpl.props.browserGroup).toBe('Mechanical Plans')

    for (const vid of ['v-plan-1', 'v-plan-2']) {
      const resolved = resolveViewProps(model.elements, model.elements[vid] as ViewElement)
      expect(resolved.props.detailLevel).toBe('fine')
      expect(resolved.props.showHiddenLines).toBe(true)
      expect(resolved.props.hideDeviceMarks).toBe(false)
      expect(resolved.props.browserGroup).toBe('Mechanical Plans')
    }
  })

  test('clicking "Edit template" on a locked view_range notice focuses the view_range group', async () => {
    renderPanel(makeModelWithBoundViews())

    const rangeEditBtn = screen.getByTestId('vp-lock-notice-edit-view_range')
    expect(rangeEditBtn).toHaveTextContent('Edit template')
    fireEvent.click(rangeEditBtn)

    expect(await screen.findByTestId('manage-view-templates-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('vt-prop-group-view_range')).toHaveAttribute('data-focused', 'true')
    expect(screen.getByTestId('vt-prop-group-view_range')).toHaveAttribute('data-open', 'true')
    expect(screen.getByTestId('vt-prop-top-ref')).toBeInTheDocument()
    // Other groups stay collapsed initially
    expect(screen.getByTestId('vt-prop-group-detail_level')).toHaveAttribute('data-open', 'false')
  })

  test('Detach from this view preserves all resolved template settings non-destructively', async () => {
    const { commands, getModel } = renderPanel(makeModelWithBoundViews())

    // Open Manage dialog and inspect the Detach button's non-destructive hint
    fireEvent.click(screen.getByTestId('vp-template-manage'))
    expect(await screen.findByTestId('manage-view-templates-dialog')).toBeInTheDocument()

    const detachBtn = screen.getByTestId('vt-manage-apply-toggle')
    expect(detachBtn).toHaveTextContent('Detach from this view')
    expect(detachBtn).toHaveAttribute('title', expect.stringMatching(/keeping this view's current settings/i))

    fireEvent.click(detachBtn)

    await waitFor(() => {
      expect(screen.getByTestId('vt-manage-apply-toggle')).toHaveTextContent('Apply to this view')
    })

    expect(commands).toContainEqual({
      type: 'set_view_properties',
      viewId: 'v-plan-1',
      props: { viewTemplateId: null },
    })

    // Template is unbound, yet every locked template setting was baked into v-plan-1's own props
    const detachedView = getModel().elements['v-plan-1'] as ViewElement
    expect(detachedView.props?.viewTemplateId).toBeUndefined()
    expect(detachedView.props?.discipline).toBe('mechanical')
    expect(detachedView.props?.detailLevel).toBe('medium')
    expect(detachedView.props?.scale).toBe(48)
    expect(detachedView.props?.visualStyle).toBe('hidden_line')
    expect(detachedView.props?.viewTopRef).toBe('level_above')
    expect(detachedView.props?.viewTopMm).toBeUndefined()
    expect(detachedView.props?.cutHeightMm).toBe(1524)
    expect(detachedView.props?.categoryOverrides).toEqual({ pipe: { visible: false } })
    expect(detachedView.props?.hiddenDraftingCategories).toEqual(['tags'])
    expect(detachedView.props?.hideDeviceMarks).toBe(true)
    expect(detachedView.props?.showClearanceLabels).toBe(false)

    // Meanwhile, v-plan-2 remains bound to vt-mech
    expect((getModel().elements['v-plan-2'] as ViewElement).props?.viewTemplateId).toBe('vt-mech')
  })
})
