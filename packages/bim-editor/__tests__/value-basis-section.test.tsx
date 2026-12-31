import { fireEvent, render, screen, within } from '@testing-library/react'
import { createShowcaseDemoModel } from '@permitzip/bim-first-party/seed'
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Wall,
} from '@permitzip/bim-kernel'
import { VALUES_BASIS_FEATURE, readBasis, storedValueBasis } from '@permitzip/bim-kernel/basis'
import { useState } from 'react'
import { ValueBasisSection } from '../src/editor/basis/ValueBasisSection'
import {
  buildClearBasisCommand,
  buildSetBasisCommand,
  validateBasisKey,
} from '../src/editor/basis/value-basis-model'

beforeAll(() => {
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => {}
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {}
  }
})

function runOnModel(model: ModelState, command: Command, features: readonly string[] | null = null) {
  return withUpgradePolicy(
    (feature) => (features === null ? true : features.includes(feature)),
    () => executeCommand(model, command),
  )
}

function selectOption(trigger: HTMLElement, optionText: string | RegExp) {
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  const option = screen.getByRole('option', { name: optionText })
  fireEvent.click(option)
}

function Harness({
  initialModel,
  elementId,
  canEdit = true,
  blockedReason = "Live editing isn't connected, so changes can't be saved",
  serverFeatures = [VALUES_BASIS_FEATURE, 'elements:core'],
  onCommandSpy,
}: {
  readonly initialModel: ModelState
  readonly elementId: string
  readonly canEdit?: boolean
  readonly blockedReason?: string
  readonly serverFeatures?: readonly string[]
  readonly onCommandSpy?: (command: Command, modelAfter: ModelState) => void
}) {
  const [model, setModel] = useState(initialModel)
  const submit = (command: Command): string | null => {
    const res = runOnModel(model, command, serverFeatures)
    if (!res.ok) return res.error.message
    setModel(res.model)
    onCommandSpy?.(command, res.model)
    return null
  }
  return (
    <ValueBasisSection
      model={model}
      elementId={elementId}
      canEdit={canEdit}
      blockedReason={blockedReason}
      serverFeatures={serverFeatures}
      submit={submit}
    />
  )
}

describe('ValueBasisSection (#2315)', () => {
  let showcase: ModelState

  beforeAll(() => {
    showcase = createShowcaseDemoModel('value-basis-section-test')
  })

  it('renders Showcase seeded per-value bases on w-l1-s-west', () => {
    render(<Harness initialModel={showcase} elementId="w-l1-s-west" />)

    expect(screen.getByTestId('inspector-value-basis')).toBeInTheDocument()
    const recordBlock = screen.getByTestId('value-basis-record')
    expect(within(recordBlock).getByTestId('value-basis-record-empty')).toHaveTextContent('Not recorded')

    const heightCard = screen.getByTestId('value-basis-entry-height')
    expect(heightCard).toHaveTextContent('height')
    expect(heightCard).toHaveTextContent('Rule of thumb')
    expect(heightCard).toHaveTextContent('Old drawings: 1962 section A, scaled')
    expect(heightCard).toHaveTextContent('Low confidence')

    const thicknessCard = screen.getByTestId('value-basis-entry-thickness')
    expect(thicknessCard).toHaveTextContent('thickness')
    expect(thicknessCard).toHaveTextContent('Measured')
    expect(thicknessCard).toHaveTextContent('Survey: Site visit, 4 Nov 2026')
    expect(thicknessCard).toHaveTextContent('High confidence')
  })

  it('renders Showcase seeded placeholder record basis and weaker-record dependency warning on stair-main', () => {
    render(<Harness initialModel={showcase} elementId="stair-main" />)

    const recordBlock = screen.getByTestId('value-basis-record')
    expect(within(recordBlock).getByTestId('value-basis-rung-badge')).toHaveTextContent('Assumed')
    expect(within(recordBlock).getByTestId('value-basis-placeholder-badge')).toHaveTextContent('Placeholder')
    expect(within(recordBlock).getByTestId('value-basis-source')).toHaveTextContent('Person: Placeholder until the stair is surveyed')

    const widthCard = screen.getByTestId('value-basis-entry-widthMm')
    expect(widthCard).toHaveTextContent('Measured')
    expect(widthCard).toHaveTextContent('Survey: Opening measured, 4 Nov 2026')
    expect(screen.getByTestId('value-basis-weaker-record-widthMm')).toHaveTextContent(/Whole element is Assumed \(placeholder\)/)
  })

  it('sets and clears record-level basis without altering per-value entries or geometry', () => {
    const seen: { cmd: Command; model: ModelState }[] = []
    const wallBefore = showcase.elements['w-l1-s-west'] as Wall

    render(
      <Harness
        initialModel={showcase}
        elementId="w-l1-s-west"
        onCommandSpy={(cmd, model) => seen.push({ cmd, model })}
      />,
    )

    fireEvent.click(screen.getByTestId('value-basis-record-edit'))
    selectOption(screen.getByTestId('value-basis-maturity-select'), 'Calculated')
    selectOption(screen.getByTestId('value-basis-source-kind-select'), 'Calculation')
    fireEvent.change(screen.getByTestId('value-basis-source-ref-input'), { target: { value: 'Structural load sheet S-1' } })
    selectOption(screen.getByTestId('value-basis-confidence-select'), 'Medium')
    fireEvent.click(screen.getByTestId('value-basis-save'))

    expect(seen).toHaveLength(1)
    expect(seen[0]!.cmd).toMatchObject({
      type: 'set_element_basis',
      elementId: 'w-l1-s-west',
      basis: {
        maturity: 'calculated',
        source: { kind: 'calc', ref: 'Structural load sheet S-1' },
        confidence: 'medium',
      },
    })
    const wallAfterSet = seen[0]!.model.elements['w-l1-s-west'] as Wall
    expect(readBasis(wallAfterSet)).toMatchObject({
      known: true,
      from: 'stored',
      basis: { maturity: 'calculated', source: { kind: 'calc', ref: 'Structural load sheet S-1' }, confidence: 'medium' },
    })
    expect(storedValueBasis(wallAfterSet, 'height')?.maturity).toBe('rule_of_thumb')
    expect(storedValueBasis(wallAfterSet, 'thickness')?.maturity).toBe('measured')
    expect(wallAfterSet.start).toEqual(wallBefore.start)
    expect(wallAfterSet.end).toEqual(wallBefore.end)
    expect(wallAfterSet.height).toBe(wallBefore.height)
    expect(wallAfterSet.thickness).toBe(wallBefore.thickness)

    // UI reflects the saved record basis and timestamp
    const recordBlock = screen.getByTestId('value-basis-record')
    expect(within(recordBlock).getByTestId('value-basis-rung-badge')).toHaveTextContent('Calculated')
    expect(within(recordBlock).getByTestId('value-basis-source')).toHaveTextContent('Calculation: Structural load sheet S-1')
    expect(within(recordBlock).getByTestId('value-basis-timestamp')).toBeInTheDocument()

    // Clear ONLY record basis; per-value entries stay intact
    fireEvent.click(screen.getByTestId('value-basis-record-clear'))
    expect(seen).toHaveLength(2)
    expect(seen[1]!.cmd).toEqual({ type: 'set_element_basis', elementId: 'w-l1-s-west', basis: null })
    const wallAfterClear = seen[1]!.model.elements['w-l1-s-west'] as Wall
    expect(readBasis(wallAfterClear).known).toBe(false)
    expect(storedValueBasis(wallAfterClear, 'height')?.maturity).toBe('rule_of_thumb')
    expect(storedValueBasis(wallAfterClear, 'thickness')?.maturity).toBe('measured')
    expect(screen.getByTestId('value-basis-record-empty')).toHaveTextContent('Not recorded')
  })

  it('adds a custom per-value basis, edits an existing entry, and clears one entry while preserving others', () => {
    const seen: { cmd: Command; model: ModelState }[] = []
    const wallBefore = showcase.elements['w-l1-s-west'] as Wall

    render(
      <Harness
        initialModel={showcase}
        elementId="w-l1-s-west"
        onCommandSpy={(cmd, model) => seen.push({ cmd, model })}
      />,
    )

    // Add a new custom per-value basis
    fireEvent.click(screen.getByTestId('value-basis-add-value'))
    selectOption(screen.getByTestId('value-basis-key-select'), 'Custom key…')

    // Rejects invalid key syntax before submitting
    fireEvent.change(screen.getByTestId('value-basis-custom-key-input'), { target: { value: '123 bad key' } })
    fireEvent.click(screen.getByTestId('value-basis-save'))
    expect(screen.getByTestId('value-basis-validation-error')).toBeInTheDocument()
    expect(seen).toHaveLength(0)

    // Rejects duplicate key before submitting
    fireEvent.change(screen.getByTestId('value-basis-custom-key-input'), { target: { value: 'height' } })
    fireEvent.click(screen.getByTestId('value-basis-save'))
    expect(screen.getByTestId('value-basis-validation-error')).toHaveTextContent(/already has a basis entry/)
    expect(seen).toHaveLength(0)

    // Valid custom dotted key
    fireEvent.change(screen.getByTestId('value-basis-custom-key-input'), { target: { value: 'qto.length' } })
    selectOption(screen.getByTestId('value-basis-maturity-select'), 'Field verified')
    selectOption(screen.getByTestId('value-basis-source-kind-select'), 'LiDAR')
    fireEvent.change(screen.getByTestId('value-basis-source-ref-input'), { target: { value: 'Scan pass 2' } })
    selectOption(screen.getByTestId('value-basis-confidence-select'), 'High')
    fireEvent.click(screen.getByTestId('value-basis-save'))

    expect(seen).toHaveLength(1)
    expect(seen[0]!.cmd).toMatchObject({
      type: 'set_element_basis',
      elementId: 'w-l1-s-west',
      key: 'qto.length',
      basis: { maturity: 'field_verified', source: { kind: 'lidar', ref: 'Scan pass 2' }, confidence: 'high' },
    })
    expect(screen.getByTestId('value-basis-entry-qto.length')).toHaveTextContent('Field verified')
    expect(screen.getByTestId('value-basis-entry-qto.length')).toHaveTextContent('LiDAR: Scan pass 2')

    // Clear ONLY height; thickness & qto.length and wall geometry remain untouched
    fireEvent.click(screen.getByTestId('value-basis-clear-height'))
    expect(seen).toHaveLength(2)
    expect(seen[1]!.cmd).toEqual({ type: 'set_element_basis', elementId: 'w-l1-s-west', key: 'height', basis: null })
    const wallAfter = seen[1]!.model.elements['w-l1-s-west'] as Wall
    expect(storedValueBasis(wallAfter, 'height')).toBeNull()
    expect(storedValueBasis(wallAfter, 'thickness')?.maturity).toBe('measured')
    expect(storedValueBasis(wallAfter, 'qto.length')?.maturity).toBe('field_verified')
    expect(wallAfter.height).toBe(wallBefore.height)
    expect(wallAfter.thickness).toBe(wallBefore.thickness)
    expect(screen.queryByTestId('value-basis-entry-height')).not.toBeInTheDocument()
  })

  it('disables editing with a clear explanation when read-only, element-locked, group-locked, or on an older server', () => {
    // 1. Read-only / viewer mode
    const { unmount } = render(
      <Harness
        initialModel={showcase}
        elementId="w-l1-s-west"
        canEdit={false}
        blockedReason="You have view-only access to this model."
      />,
    )
    expect(screen.getByTestId('value-basis-blocked')).toHaveTextContent('You have view-only access to this model.')
    expect(screen.getByTestId('value-basis-add-value')).toBeDisabled()
    expect(screen.getByTestId('value-basis-record-edit')).toBeDisabled()
    expect(screen.getByTestId('value-basis-clear-height')).toBeDisabled()
    unmount()

    // 2. Older server without values:basis capability
    const oldServer = render(
      <Harness
        initialModel={showcase}
        elementId="w-l1-s-west"
        serverFeatures={['elements:core']}
      />,
    )
    expect(screen.getByTestId('value-basis-blocked')).toHaveTextContent(/older version/)
    expect(screen.getByTestId('value-basis-add-value')).toBeDisabled()
    expect(screen.getByTestId('value-basis-record-edit')).toBeDisabled()
    oldServer.unmount()

    // 3. Locked element (existing conditions via lock_elements)
    const lockRes = runOnModel(showcase, {
      type: 'lock_elements',
      elementIds: [asElementId('w-l1-s-west')],
      state: 'existing',
      reason: 'Survey frozen',
    })
    expect(lockRes.ok).toBe(true)
    if (lockRes.ok) {
      const lockedView = render(<Harness initialModel={lockRes.model} elementId="w-l1-s-west" />)
      expect(screen.getByTestId('value-basis-blocked')).toHaveTextContent(/locked as existing conditions \(Survey frozen\)/)
      expect(screen.getByTestId('value-basis-add-value')).toBeDisabled()
      expect(screen.getByTestId('value-basis-clear-height')).toBeDisabled()
      lockedView.unmount()
    }

    // 4. Organization pin-locked element (via set_element_locks)
    const pinRes = runOnModel(showcase, {
      type: 'set_element_locks',
      ids: [asElementId('w-l1-s-west')],
      locked: true,
    })
    expect(pinRes.ok).toBe(true)
    if (pinRes.ok) {
      const pinnedView = render(<Harness initialModel={pinRes.model} elementId="w-l1-s-west" />)
      expect(screen.getByTestId('value-basis-blocked')).toHaveTextContent(/is locked, so it can't be changed/)
      expect(screen.getByTestId('value-basis-add-value')).toBeDisabled()
      expect(screen.getByTestId('value-basis-record-edit')).toBeDisabled()
      pinnedView.unmount()
    }
  })

  it('surfaces kernel refusals cleanly without losing form state', () => {
    const submit = jest.fn(() => 'Server refused basis edit: locked by policy.')
    render(
      <ValueBasisSection
        model={showcase}
        elementId="w-l1-s-west"
        canEdit
        blockedReason="blocked"
        serverFeatures={[VALUES_BASIS_FEATURE]}
        submit={submit}
      />,
    )

    fireEvent.click(screen.getByTestId('value-basis-record-edit'))
    fireEvent.click(screen.getByTestId('value-basis-save'))

    expect(submit).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('value-basis-error')).toHaveTextContent('Server refused basis edit: locked by policy.')
    expect(screen.getByTestId('value-basis-editor-form')).toBeInTheDocument()
  })

  it('returns null for non-eligible element kinds such as levels', () => {
    const level = Object.values(showcase.elements).find((el) => el.kind === 'level')
    expect(level).toBeDefined()
    const { container } = render(<Harness initialModel={showcase} elementId={level!.id} />)
    expect(container.firstChild).toBeNull()
  })

  it('renders cleanly with theme-adaptive semantic tokens in both Light and Dark containers', () => {
    const light = render(
      <div className="light">
        <Harness initialModel={showcase} elementId="stair-main" />
      </div>,
    )
    const lightBadge = within(light.getByTestId('value-basis-record')).getByTestId('value-basis-rung-badge')
    expect(lightBadge.className).toContain('bg-warning-50')
    expect(lightBadge.className).toContain('text-warning-800')
    const lightMeasured = within(light.getByTestId('value-basis-entry-widthMm')).getByTestId('value-basis-rung-badge')
    expect(lightMeasured.className).toContain('bg-success-50')
    expect(lightMeasured.className).toContain('text-success-800')
    light.unmount()

    const dark = render(
      <div className="dark">
        <Harness initialModel={showcase} elementId="stair-main" />
      </div>,
    )
    const darkBadge = within(dark.getByTestId('value-basis-record')).getByTestId('value-basis-rung-badge')
    expect(darkBadge.className).toContain('bg-warning-50')
    expect(darkBadge.className).toContain('text-warning-800')
    dark.unmount()
  })

  it('validates keys and builds atomic set/clear commands cleanly', () => {
    expect(validateBasisKey('height')).toBeNull()
    expect(validateBasisKey('architecture.risers')).toBeNull()
    expect(validateBasisKey('')).not.toBeNull()
    expect(validateBasisKey('9bad')).not.toBeNull()

    const setCmd = buildSetBasisCommand(
      'w1',
      'height',
      { maturity: 'measured', sourceKind: 'survey', sourceRef: '  Tape  ', confidence: 'high' },
      [{ id: 'measured', label: 'Measured', order: 70 }],
      '2026-11-04T12:00:00.000Z',
    )
    expect(setCmd.command).toEqual({
      type: 'set_element_basis',
      elementId: 'w1',
      key: 'height',
      basis: { maturity: 'measured', source: { kind: 'survey', ref: 'Tape' }, confidence: 'high', at: '2026-11-04T12:00:00.000Z' },
    })
    expect(setCmd.undoLabel).toBe('record height basis as measured')

    const clearCmd = buildClearBasisCommand('w1', 'height')
    expect(clearCmd.command).toEqual({ type: 'set_element_basis', elementId: 'w1', key: 'height', basis: null })
    expect(clearCmd.undoLabel).toBe('clear height basis')
  })
})

describe('Value basis when the stored source changes', () => {
  const id = asElementId('basis-wall')
  const wall = (ref: string, confidence = 'high'): ModelState => {
    const basis = { maturity: 'measured', source: { kind: 'survey', ref }, confidence }
    const item: Wall = {
      id, kind: 'wall', version: 1, authoredRev: {},
      start: { x: 0, y: 0 }, end: { x: 2000, y: 0 }, thickness: 150, height: 3000, wallType: 'Partition',
      provenance: { basis }, valueBasis: { height: basis },
    }
    return { modelId: 'basis-refresh', revision: asRevision(1), elements: { [id]: item }, connections: [], settings: DEFAULT_SETTINGS }
  }

  it.each(['record-edit', 'edit-height'])('refuses a stale %s draft without losing it', (control) => {
    const submit = jest.fn(() => null)
    const draw = (model: ModelState) => (
      <ValueBasisSection model={model} elementId={id} canEdit blockedReason="" submit={submit} />
    )
    const view = render(draw(wall('Survey A')))
    fireEvent.click(screen.getByTestId('value-basis-' + control))
    fireEvent.change(screen.getByTestId('value-basis-source-ref-input'), { target: { value: 'My edit' } })
    view.rerender(draw(wall('Survey B')))
    fireEvent.click(screen.getByTestId('value-basis-save'))
    expect(submit).not.toHaveBeenCalled()
    expect(screen.getByTestId('value-basis-validation-error')).toHaveTextContent(/changed/)
    expect(screen.getByTestId('value-basis-source-ref-input')).toHaveValue('My edit')
    fireEvent.click(screen.getByTestId('value-basis-cancel'))
    fireEvent.click(screen.getByTestId('value-basis-' + control))
    expect(screen.getByTestId('value-basis-source-ref-input')).toHaveValue('Survey B')
    view.rerender(draw({ ...wall('Survey B'), revision: asRevision(3) }))
    fireEvent.click(screen.getByTestId('value-basis-save'))
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('requires a choice before replacing unknown confidence', () => {
    const submit = jest.fn(() => null)
    render(<ValueBasisSection model={wall('Survey A', 'legacy.covered')} elementId={id} canEdit blockedReason="" submit={submit} />)
    fireEvent.click(screen.getByTestId('value-basis-edit-height'))
    fireEvent.change(screen.getByTestId('value-basis-source-ref-input'), { target: { value: 'Updated' } })
    fireEvent.click(screen.getByTestId('value-basis-save'))
    expect(submit).not.toHaveBeenCalled()
    expect(screen.getByTestId('value-basis-validation-error')).toHaveTextContent('legacy.covered')
    selectOption(screen.getByTestId('value-basis-confidence-select'), 'Low')
    fireEvent.click(screen.getByTestId('value-basis-save'))
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      type: 'set_element_basis', key: 'height',
      basis: expect.objectContaining({ confidence: 'low', source: { kind: 'survey', ref: 'Updated' } }),
    }), expect.any(String))
  })

  it('does not truncate an existing source reference', () => {
    const submit = jest.fn(() => null)
    render(<ValueBasisSection model={wall('A'.repeat(501))} elementId={id} canEdit blockedReason="" submit={submit} />)
    fireEvent.click(screen.getByTestId('value-basis-record-edit'))
    fireEvent.click(screen.getByTestId('value-basis-save'))
    expect(submit).not.toHaveBeenCalled()
    expect(screen.getByTestId('value-basis-validation-error')).toHaveTextContent(/500/)
  })
})
