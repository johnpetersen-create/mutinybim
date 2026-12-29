/**
 * @jest-environment jsdom
 *
 * Tests View Template UI flows in ViewPropertiesPanel & ViewTemplateSection (issue #671):
 * - Pure helpers: extractTemplatePropsFromView & defaultLocksForView
 * - Empty-model discoverability (controls stay visible with 0 templates)
 * - Apply / switch / detach View Templates via real kernel commands
 * - Granular lock enforcement & TemplateLockNotice banners across all 7 lock groups
 * - Create template from current view (with and without immediate apply, duplicate guard)
 * - Manage templates (rename, edit locks live, sync from current view, delete unused & bound)
 * - Read-only mode enforcement
 */
import { useRef, useState } from 'react'
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  DEFAULT_SETTINGS,
  asElementId,
  asRevision,
  executeCommand,
  resolveViewProps,
  unitSystemOf,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type ViewElement,
  type ViewProps,
  type ViewTemplateElement,
} from '@permitzip/bim-kernel'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import { ViewPropertiesPanel } from '../src/editor/views-sheets/ViewPropertiesPanel'
import {
  defaultLocksForView,
  extractTemplatePropsFromView,
} from '../src/editor/views-sheets/ViewTemplateSection'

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

function emptyModel(modelId = 'vt-ui-test'): ModelState {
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

function makeBaseModel(): ModelState {
  return runCmds(emptyModel(), [
    { type: 'create_level', levelId: 'lvl-1', name: 'Level 1', elevationMm: 0 },
    { type: 'create_level', levelId: 'lvl-2', name: 'Level 2', elevationMm: 3658 },
    {
      type: 'create_view',
      viewId: 'v-plan-1',
      name: 'Level 1 — Plan',
      viewType: 'floor_plan',
      props: {
        level: 'Level 1',
        scale: 48,
        discipline: 'architecture',
        detailLevel: 'medium',
        visualStyle: 'shaded_edges',
        cutHeightMm: 1219,
        viewTopRef: 'associated_level',
        viewTopMm: 3048,
        hideDeviceMarks: false,
        showClearanceLabels: true,
        hiddenDraftingCategories: ['insulation'],
        categoryOverrides: {
          duct: { visible: false },
        },
      },
    },
  ])
}

function makeModelWithTemplates(): ModelState {
  return runCmds(makeBaseModel(), [
    {
      type: 'create_view_template',
      viewTemplateId: 'vt-mech',
      name: 'Mech — HVAC Plan',
      description: 'Locks discipline, view range, visual style, and visibility overrides.',
      viewTypes: ['floor_plan'],
      locks: ['discipline', 'view_range', 'visual_style', 'category_overrides'],
      props: {
        discipline: 'mechanical',
        viewTopRef: 'level_above',
        cutHeightMm: 1219,
        viewBottomMm: 0,
        visualStyle: 'hidden_line',
        categoryOverrides: {
          pipe: { visible: false },
        },
        hiddenDraftingCategories: ['tags'],
      },
    },
    {
      type: 'create_view_template',
      viewTemplateId: 'vt-elec',
      name: 'Elec — Power Plan',
      description: 'Locks discipline and annotations.',
      viewTypes: ['floor_plan'],
      locks: ['discipline', 'annotations'],
      props: {
        discipline: 'electrical',
        hideDeviceMarks: true,
        showClearanceLabels: false,
      },
    },
    {
      type: 'create_view_template',
      viewTemplateId: 'vt-rcp-only',
      name: 'Elec — Lighting RCP',
      viewTypes: ['ceiling_plan'],
      locks: ['discipline'],
      props: { discipline: 'electrical' },
    },
    {
      type: 'create_view_template',
      viewTemplateId: 'vt-unused',
      name: 'Unused Plan Standard',
      viewTypes: ['floor_plan'],
      locks: ['detail_level'],
      props: { scale: 96, detailLevel: 'coarse' },
    },
  ])
}

interface HarnessResult {
  readonly commands: Command[]
  readonly getModel: () => ModelState
}

function renderPanel(
  initialModel: ModelState,
  viewId = 'v-plan-1',
  options: { readonly canEdit?: boolean; readonly blockedReason?: string } = {},
): HarnessResult {
  const { canEdit = true, blockedReason = 'Read-only access' } = options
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
            model={model}
            view={view}
            units={unitSystemOf(model)}
            canEdit={canEdit}
            blockedReason={blockedReason}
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

async function selectTemplateOption(optionTestId: string) {
  const trigger = screen.getByTestId('vp-view-template')
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
  fireEvent.pointerUp(trigger, { button: 0, pointerType: 'mouse' })
  fireEvent.click(trigger)
  const option = await screen.findByTestId(optionTestId)
  fireEvent.pointerUp(option, { button: 0, pointerType: 'mouse' })
  fireEvent.click(option)
}

describe('Drawing scales in model units', () => {
  test('a metric menu edits the numeric denominator and the template summary and picker agree', async () => {
    const initial = makeModelWithTemplates()
    const { getModel } = renderPanel({ ...initial, settings: { ...DEFAULT_SETTINGS, unitSystem: 'metric' } })
    const trigger = screen.getByTestId('vp-view-scale')
    expect(trigger).toHaveTextContent('1:48')
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    fireEvent.pointerUp(trigger, { button: 0, pointerType: 'mouse' })
    fireEvent.click(trigger)
    const choice = await screen.findByRole('option', { name: '1:128' })
    expect(screen.getByRole('option', { name: '1:2' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '1:384' })).toBeInTheDocument()
    fireEvent.pointerUp(choice, { button: 0, pointerType: 'mouse' })
    fireEvent.click(choice)
    expect((getModel().elements['v-plan-1'] as ViewElement).props?.scale).toBe(128)
    expect(trigger).toHaveTextContent('1:128')

    fireEvent.click(screen.getByTestId('vp-template-manage'))
    fireEvent.click(await screen.findByTestId('vt-manage-item-vt-unused'))
    const group = screen.getByTestId('vt-prop-group-toggle-detail_level')
    expect(group).toHaveTextContent('Coarse · 1:96')
    if (group.getAttribute('aria-expanded') !== 'true') fireEvent.click(group)
    expect(screen.getByTestId('vt-prop-scale')).toHaveTextContent('1:96')
  })

  test('an imperial view retains its architectural notation', () => {
    const initial = runCmds(makeBaseModel(), [
      { type: 'set_view_properties', viewId: 'v-plan-1', props: { scale: 128 } },
    ])
    renderPanel(initial)
    expect(screen.getByTestId('vp-view-scale')).toHaveTextContent(`3/32" = 1'-0"`)
  })
})

describe('ViewTemplateSection pure helpers', () => {
  test('extractTemplatePropsFromView captures only locked groups, drops view-instance fields, and strips view-local pack hints', () => {
    const viewProps: ViewProps = {
      level: 'Level 1',
      levelElevationMm: 0,
      viewTemplateId: asElementId('vt-old'),
      cropView: true,
      showCropBox: true,
      hiddenElementIds: ['el-1'],
      discipline: 'electrical',
      scale: 48,
      detailLevel: 'fine',
      visualStyle: 'hidden_line',
      showHiddenLines: true,
      cutHeightMm: 1219,
      viewTopRef: 'level_above',
      hideDeviceMarks: true,
      categoryOverrides: { duct: { visible: false } },
      hiddenDraftingCategories: ['tags'],
      circuitGraphics: {
        style: 'chamfered',
        hashMarks: 'hots_neutral',
        hints: { 'c-1': { homeRun: { tipOffset: { x: 10, y: 20 } } } },
      },
    }

    const extracted = extractTemplatePropsFromView(viewProps, ['discipline', 'category_overrides', 'pack_props'])
    expect(extracted).toEqual({
      discipline: 'electrical',
      categoryOverrides: { duct: { visible: false } },
      hiddenDraftingCategories: ['tags'],
      circuitGraphics: {
        style: 'chamfered',
        hashMarks: 'hots_neutral',
      },
    })
    // Unlocked groups and view-instance fields must not leak into template props
    expect((extracted as Record<string, unknown>).level).toBeUndefined()
    expect((extracted as Record<string, unknown>).viewTemplateId).toBeUndefined()
    expect((extracted as Record<string, unknown>).cropView).toBeUndefined()
    expect((extracted as Record<string, unknown>).scale).toBeUndefined()
    expect((extracted as Record<string, unknown>).cutHeightMm).toBeUndefined()
    expect((extracted as Record<string, unknown>).visualStyle).toBeUndefined()
    expect((extracted as Record<string, unknown>).hideDeviceMarks).toBeUndefined()
  })

  test('extractTemplatePropsFromView omits pack_props records that only contain view-local hints', () => {
    const viewProps = {
      circuitGraphics: { hints: { 'c-1': {} } },
    } as unknown as ViewProps

    const extracted = extractTemplatePropsFromView(viewProps, ['pack_props'])
    expect(extracted).toEqual({})
  })

  test('defaultLocksForView picks sensible defaults per view type and pack settings', () => {
    const model = makeBaseModel()
    const plan = model.elements['v-plan-1'] as ViewElement
    expect(defaultLocksForView(plan, plan.props ?? {})).toEqual([
      'category_overrides',
      'discipline',
      'visual_style',
      'detail_level',
      'view_range',
      'annotations',
    ])

    const withPackProps: ViewProps = {
      ...(plan.props ?? {}),
      circuitGraphics: { style: 'orthogonal' },
    }
    expect(defaultLocksForView(plan, withPackProps)).toContain('pack_props')
    // A new plan starts with both footprints on; turning one off is a choice worth locking.
    expect(defaultLocksForView(plan, { ...(plan.props ?? {}), componentFootprints: { furniture: false, casework: true } })).toContain('pack_props')

    const detailView: ViewElement = { ...plan, viewType: 'detail' }
    expect(defaultLocksForView(detailView, detailView.props ?? {})).toEqual([
      'category_overrides',
      'detail_level',
    ])
  })
})

describe('ViewPropertiesPanel View Templates UI (#671)', () => {
  test('renders View Template selector and create/manage controls even when the model has no templates yet', () => {
    renderPanel(makeBaseModel())

    expect(screen.getByTestId('vp-view-template-section')).toBeInTheDocument()
    expect(screen.getByTestId('vp-view-template')).toHaveTextContent('None (custom)')
    expect(screen.getByTestId('vp-template-create')).toBeEnabled()
    expect(screen.getByTestId('vp-template-manage')).toBeEnabled()
    expect(screen.queryByTestId('vp-template-lock-banner')).not.toBeInTheDocument()
  })

  test('applies and switches templates, shows granular lock indicators, and detaches cleanly', async () => {
    const { commands, getModel } = renderPanel(makeModelWithTemplates())

    // Open template dropdown: compatible floor_plan templates appear; ceiling_plan-only template is excluded
    const trigger = screen.getByTestId('vp-view-template')
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    fireEvent.pointerUp(trigger, { button: 0, pointerType: 'mouse' })
    fireEvent.click(trigger)

    expect(await screen.findByTestId('vp-view-template-vt-mech')).toBeInTheDocument()
    expect(screen.getByTestId('vp-view-template-vt-elec')).toBeInTheDocument()
    expect(screen.queryByTestId('vp-view-template-vt-rcp-only')).not.toBeInTheDocument()

    // Select Mech — HVAC Plan
    const mechOpt = screen.getByTestId('vp-view-template-vt-mech')
    fireEvent.pointerUp(mechOpt, { button: 0, pointerType: 'mouse' })
    fireEvent.click(mechOpt)

    await waitFor(() => {
      expect(screen.getByTestId('vp-template-lock-banner')).toBeInTheDocument()
    })

    expect(commands).toContainEqual({
      type: 'set_view_properties',
      viewId: 'v-plan-1',
      props: { viewTemplateId: 'vt-mech' },
    })

    // Lock badges reflect the template's exact locked groups
    expect(screen.getByTestId('vp-template-lock-badge-discipline')).toHaveTextContent('Discipline')
    expect(screen.getByTestId('vp-template-lock-badge-view_range')).toHaveTextContent('View range')
    expect(screen.getByTestId('vp-template-lock-badge-visual_style')).toHaveTextContent('Visual style')
    expect(screen.getByTestId('vp-template-lock-badge-category_overrides')).toHaveTextContent('Visibility / Graphics')
    expect(screen.queryByTestId('vp-template-lock-badge-detail_level')).not.toBeInTheDocument()

    // Locked controls are disabled and show inline lock notices
    expect(screen.getByTestId('vp-disc')).toBeDisabled()
    expect(screen.getByTestId('vp-top-ref')).toBeDisabled()
    expect(screen.getByTestId('view-visual-style')).toBeDisabled()
    expect(screen.getByTestId('vp-draft-tags')).toBeDisabled()
    expect(screen.getByTestId('vp-lock-notice-view_range')).toBeInTheDocument()
    expect(screen.getByTestId('vp-lock-notice-visual_style')).toBeInTheDocument()
    expect(screen.getByTestId('vp-lock-notice-category_overrides')).toBeInTheDocument()
    expect(screen.getByTestId('vp-lock-notice-drafting')).toBeInTheDocument()

    // Unlocked controls stay editable (detail_level is NOT locked even though visual_style IS locked!)
    expect(screen.getByTestId('vp-view-scale')).toBeEnabled()
    expect(screen.getByTestId('view-symbol-scale')).toBeEnabled()
    expect(screen.getByTestId('vp-clearance-labels')).toBeEnabled()
    expect(screen.queryByTestId('vp-lock-notice-detail_level')).not.toBeInTheDocument()
    expect(screen.queryByTestId('vp-lock-notice-annotations')).not.toBeInTheDocument()

    const outlines = screen.getByTestId('vp-clearance-outlines')
    expect(outlines).toBeChecked()
    fireEvent.click(outlines)
    await waitFor(() => expect(screen.getByTestId('vp-clearance-labels')).toBeDisabled())
    expect((getModel().elements['v-plan-1'] as ViewElement).props?.showClearanceOutlines).toBe(false)
    fireEvent.click(outlines)
    await waitFor(() => expect(screen.getByTestId('vp-clearance-labels')).toBeChecked())

    // Switch directly to Elec — Power Plan (locks discipline + annotations only)
    await selectTemplateOption('vp-view-template-vt-elec')
    await waitFor(() => {
      expect(screen.getByTestId('vp-template-lock-badge-annotations')).toBeInTheDocument()
    })
    expect(screen.getByTestId('vp-clearance-outlines')).toBeDisabled()
    expect(screen.getByTestId('vp-clearance-labels')).toBeDisabled()
    expect(screen.getByTestId('vp-hide-device-marks')).toBeDisabled()
    expect(screen.getByTestId('vp-top-ref')).toBeEnabled()
    expect(screen.getByTestId('view-visual-style')).toBeEnabled()

    // Detach via one-click Detach button
    fireEvent.click(screen.getByTestId('vp-template-detach'))
    await waitFor(() => {
      expect(screen.queryByTestId('vp-template-lock-banner')).not.toBeInTheDocument()
    })
    expect((getModel().elements['v-plan-1'] as ViewElement).props?.viewTemplateId).toBeUndefined()
    expect(screen.getByTestId('vp-disc')).toBeEnabled()
    expect(screen.getByTestId('vp-clearance-labels')).toBeEnabled()
  })

  test('creates a reusable View Template from the active view and applies it immediately', async () => {
    const { commands, getModel } = renderPanel(makeBaseModel())

    fireEvent.click(screen.getByTestId('vp-template-create'))
    expect(await screen.findByTestId('create-view-template-dialog')).toBeInTheDocument()

    fireEvent.change(screen.getByTestId('vt-create-name'), {
      target: { value: 'Arch — Standard Floor' },
    })
    fireEvent.change(screen.getByTestId('vt-create-description'), {
      target: { value: 'Captured from Level 1 floor plan' },
    })
    // Uncheck annotations so it remains editable per view
    fireEvent.click(screen.getByTestId('vt-create-lock-annotations'))

    fireEvent.click(screen.getByTestId('vt-create-submit'))

    await waitFor(() => {
      expect(screen.queryByTestId('create-view-template-dialog')).not.toBeInTheDocument()
    })

    const createCmd = commands.find((c) => c.type === 'create_view_template')
    expect(createCmd).toBeDefined()
    expect(createCmd && createCmd.type === 'create_view_template' ? createCmd.name : null).toBe('Arch — Standard Floor')

    const model = getModel()
    const created = Object.values(model.elements).find(
      (el): el is ViewTemplateElement => el.kind === 'view_template' && !el.deleted,
    )
    expect(created).toBeDefined()
    expect(created?.name).toBe('Arch — Standard Floor')
    expect(created?.description).toBe('Captured from Level 1 floor plan')
    expect(created?.viewTypes).toEqual(['floor_plan'])
    expect(created?.locks).toContain('category_overrides')
    expect(created?.locks).toContain('discipline')
    expect(created?.locks).not.toContain('annotations')
    expect(created?.props.categoryOverrides).toEqual({ duct: { visible: false } })
    expect(created?.props.hiddenDraftingCategories).toEqual(['insulation'])
    expect(created?.props.discipline).toBe('architecture')

    // Applied immediately to the active view
    const view = model.elements['v-plan-1'] as ViewElement
    expect(view.props?.viewTemplateId).toBe(created?.id)
    expect(screen.getByTestId('vp-template-lock-banner')).toHaveTextContent('Arch — Standard Floor')
  })

  test('validates duplicate template names and supports creating without applying', async () => {
    const { getModel } = renderPanel(makeModelWithTemplates())

    fireEvent.click(screen.getByTestId('vp-template-create'))
    expect(await screen.findByTestId('create-view-template-dialog')).toBeInTheDocument()

    // Duplicate name rejected inline
    fireEvent.change(screen.getByTestId('vt-create-name'), {
      target: { value: 'Mech — HVAC Plan' },
    })
    fireEvent.click(screen.getByTestId('vt-create-submit'))
    expect(screen.getByTestId('vt-create-error')).toHaveTextContent(/already exists/i)

    // Pick a unique name and uncheck immediate apply
    fireEvent.change(screen.getByTestId('vt-create-name'), {
      target: { value: 'Custom Unapplied Standard' },
    })
    fireEvent.click(screen.getByTestId('vt-create-apply'))
    fireEvent.click(screen.getByTestId('vt-create-submit'))

    await waitFor(() => {
      expect(screen.queryByTestId('create-view-template-dialog')).not.toBeInTheDocument()
    })

    const model = getModel()
    const created = Object.values(model.elements).find(
      (el): el is ViewTemplateElement => el.kind === 'view_template' && !el.deleted && el.name === 'Custom Unapplied Standard',
    )
    expect(created).toBeDefined()
    expect((model.elements['v-plan-1'] as ViewElement).props?.viewTemplateId).toBeUndefined()
  })

  test('manages existing templates: opens from locked section Edit locks, renames, toggles locks live, updates from view, and deletes unused & bound templates', async () => {
    const initial = runCmds(makeModelWithTemplates(), [
      { type: 'set_view_properties', viewId: 'v-plan-1', props: { viewTemplateId: 'vt-mech' } },
    ])
    const { getModel } = renderPanel(initial)

    // View range is initially locked; click "Edit locks" right from the View range section notice
    expect(screen.getByTestId('vp-top-ref')).toBeDisabled()
    fireEvent.click(screen.getByTestId('vp-lock-notice-edit-view_range'))

    expect(await screen.findByTestId('manage-view-templates-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('vt-manage-name')).toHaveValue('Mech — HVAC Plan')
    expect(screen.getByTestId('vt-manage-bound-views')).toHaveTextContent('Level 1 — Plan')

    // Rename template and unlock view_range
    fireEvent.change(screen.getByTestId('vt-manage-name'), {
      target: { value: 'Mech — HVAC Ductwork Plan' },
    })
    fireEvent.click(screen.getByTestId('vt-manage-lock-view_range'))
    fireEvent.click(screen.getByTestId('vt-manage-save'))

    await waitFor(() => {
      expect(screen.getByTestId('vt-manage-status')).toHaveTextContent(/Saved "Mech — HVAC Ductwork Plan"/i)
    })

    const afterSave = getModel()
    const updatedTpl = afterSave.elements['vt-mech'] as ViewTemplateElement
    expect(updatedTpl.name).toBe('Mech — HVAC Ductwork Plan')
    expect(updatedTpl.locks).not.toContain('view_range')
    expect(resolveViewProps(afterSave.elements, afterSave.elements['v-plan-1'] as ViewElement).lockedGroups.has('view_range')).toBe(false)

    // Update template settings from current view
    fireEvent.click(screen.getByTestId('vt-manage-sync-from-view'))
    await waitFor(() => {
      expect(screen.getByTestId('vt-manage-status')).toHaveTextContent(/Updated "Mech — HVAC Ductwork Plan" from Level 1 — Plan/i)
    })

    // Select unused template and delete it
    fireEvent.click(screen.getByTestId('vt-manage-item-vt-unused'))
    expect(screen.getByTestId('vt-manage-bound-views')).toHaveTextContent('Not applied to any views.')
    fireEvent.click(screen.getByTestId('vt-manage-delete'))
    fireEvent.click(screen.getByTestId('vt-manage-delete-confirm'))

    await waitFor(() => {
      expect(screen.queryByTestId('vt-manage-item-vt-unused')).not.toBeInTheDocument()
    })
    expect((getModel().elements['vt-unused'] as ViewTemplateElement).deleted).toBe(true)

    // Delete the currently bound template — warns about detaching 1 bound view, then detaches cleanly
    fireEvent.click(screen.getByTestId('vt-manage-item-vt-mech'))
    fireEvent.click(screen.getByTestId('vt-manage-delete'))
    expect(screen.getByText(/1 bound view will be detached/i)).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('vt-manage-delete-confirm'))

    await waitFor(() => {
      expect(screen.queryByTestId('vt-manage-item-vt-mech')).not.toBeInTheDocument()
    })
    const finalModel = getModel()
    expect((finalModel.elements['vt-mech'] as ViewTemplateElement).deleted).toBe(true)
    expect((finalModel.elements['v-plan-1'] as ViewElement).props?.viewTemplateId).toBeUndefined()
  })

  test('disables template mutations in read-only mode', async () => {
    const initial = runCmds(makeModelWithTemplates(), [
      { type: 'set_view_properties', viewId: 'v-plan-1', props: { viewTemplateId: 'vt-mech' } },
    ])
    renderPanel(initial, 'v-plan-1', { canEdit: false, blockedReason: 'Viewer role cannot edit' })

    expect(screen.getByTestId('vp-view-template')).toBeDisabled()
    expect(screen.getByTestId('vp-template-create')).toBeDisabled()
    expect(screen.queryByTestId('vp-template-detach')).not.toBeInTheDocument()
    expect(screen.queryByTestId('vp-template-edit-locks')).not.toBeInTheDocument()

    // Manage dialog still opens read-only to inspect templates, without mutation buttons
    fireEvent.click(screen.getByTestId('vp-template-manage'))
    expect(await screen.findByTestId('manage-view-templates-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('vt-manage-name')).toBeDisabled()
    expect(screen.queryByTestId('vt-manage-save')).not.toBeInTheDocument()
    expect(screen.queryByTestId('vt-manage-delete')).not.toBeInTheDocument()
  })
})

describe('Paper line widths for details', () => {
  beforeAll(() => installFirstPartyAddOns())

  const detail = () => runCmds(emptyModel(), [
    { type: 'create_view', viewId: 'detail', name: 'Footing', viewType: 'detail', props: { discipline: 'structure' } },
  ])

  async function choose(trigger: HTMLElement, name: RegExp) {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    fireEvent.pointerUp(trigger, { button: 0, pointerType: 'mouse' })
    fireEvent.click(trigger)
    const option = await screen.findByRole('option', { name })
    fireEvent.pointerUp(option, { button: 0, pointerType: 'mouse' })
    fireEvent.click(option)
  }

  test('the detail default can be cleared and selected again', async () => {
    const { getModel } = renderPanel(detail(), 'detail')
    const trigger = screen.getByLabelText('Graphics profile')
    expect(trigger).toHaveTextContent('Structural graphics')
    await choose(trigger, /No profile/)
    expect((getModel().elements.detail as ViewElement).props?.graphicsProfile).toBeUndefined()
    await choose(trigger, /Structural graphics/)
    expect((getModel().elements.detail as ViewElement).props?.graphicsProfile).toBe('struct.usgs-1')
  })

  test('the template can release its profile while keeping scale locked', async () => {
    const model = runCmds(detail(), [
      { type: 'create_view_template', viewTemplateId: 'vt', name: 'Footings', viewTypes: ['detail'], locks: ['detail_level'], props: { scale: 24, graphicsProfile: 'struct.usgs-1' } },
      { type: 'set_view_properties', viewId: 'detail', props: { graphicsProfile: null, viewTemplateId: 'vt' } },
    ])
    const { getModel } = renderPanel(model, 'detail')
    const trigger = screen.getByLabelText('Graphics profile')
    expect(trigger).toBeDisabled()
    expect(trigger).toHaveTextContent('Structural graphics')
    fireEvent.click(screen.getByTestId('vp-template-manage'))
    const group = await screen.findByTestId('vt-prop-group-toggle-detail_level')
    if (group.getAttribute('aria-expanded') !== 'true') fireEvent.click(group)
    await choose(screen.getByRole('combobox', { name: 'Graphics profile' }), /No profile/)
    fireEvent.click(screen.getByTestId('vt-manage-save'))
    await waitFor(() => expect((getModel().elements.vt as ViewTemplateElement).props?.graphicsProfile).toBeUndefined())
    expect(trigger).toBeEnabled()
    expect(trigger).toHaveTextContent('No profile')
    expect(screen.getByTestId('vp-view-scale')).toBeDisabled()
  })

  test('an unavailable profile is visible and can be cleared to unblock printing', async () => {
    const model = detail()
    const view = model.elements.detail as ViewElement
    const missing = { ...view, props: { ...view.props, graphicsProfile: 'removed.profile' } }
    const { getModel } = renderPanel({ ...model, elements: { ...model.elements, [view.id]: missing } }, 'detail')
    const trigger = screen.getByLabelText('Graphics profile')
    expect(trigger).toHaveTextContent('Unavailable (removed.profile)')
    expect(screen.getByText(/Printing is blocked/)).toBeInTheDocument()
    await choose(trigger, /No profile/)
    expect((getModel().elements.detail as ViewElement).props?.graphicsProfile).toBeUndefined()
    expect(screen.queryByText(/Printing is blocked/)).not.toBeInTheDocument()
  })

  test('read-only details cannot change profiles', () => {
    renderPanel(detail(), 'detail', { canEdit: false })
    expect(screen.getByLabelText('Graphics profile')).toBeDisabled()
  })

  test('plan views do not offer a detail profile', () => {
    renderPanel(makeBaseModel())
    expect(screen.queryByLabelText('Graphics profile')).not.toBeInTheDocument()
  })
})
