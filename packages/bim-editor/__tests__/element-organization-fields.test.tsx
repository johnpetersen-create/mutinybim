import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { asElementId, executeCommand, withUpgradePolicy, type BimElement, type Command, type ModelState } from '@permitzip/bim-kernel'
import { L1, modelWith, wall } from '../../bim-kernel/__tests__/a13b-fixtures'
import { ElementOrganizationFields } from '../src/editor/organization/ElementOrganizationFields'

HTMLElement.prototype.scrollIntoView ??= () => undefined
HTMLElement.prototype.hasPointerCapture ??= () => false

function opening(id: string, wallId: string, openingType: 'door' | 'window', typeId?: string): BimElement {
  const record: unknown = {
    id: asElementId(id),
    kind: 'opening',
    version: 1,
    authoredRev: {},
    partition: { level: 'Level 1', zone: 'A', discipline: 'architecture' },
    hostId: asElementId(wallId),
    openingType,
    mark: 'D-1',
    offset: 1000,
    width: 900,
    height: 2100,
    position: { x: 1000, y: 0 },
    ...(typeId ? { typeId } : {}),
  }
  return record as BimElement
}

function elementType(id: string, name: string, forKinds: readonly string[]): BimElement {
  const record: unknown = {
    id: asElementId(id),
    kind: 'element_type',
    version: 1,
    authoredRev: {},
    name,
    forKinds,
  }
  return record as BimElement
}

function runSteps(model: ModelState, steps: readonly Command[]): ModelState {
  let next = model
  for (const command of steps) {
    const res = withUpgradePolicy(() => true, () => executeCommand(next, command))
    if (!res.ok) throw new Error(`${command.type} failed: ${res.error.message}`)
    next = res.model
  }
  return next
}

function mixedModel(): ModelState {
  // Two distinct wall element_types sharing the identical display label "Standard Partition".
  const base = modelWith([
    elementType('type-wall-a', 'Standard Partition', ['wall']),
    elementType('type-wall-b', 'Standard Partition', ['wall']),
    elementType('type-door-a', '36 in Flush', ['opening']),
    wall('w-a1', { x: 0, y: 0 }, { x: 5000, y: 0 }, { typeId: 'type-wall-a' }),
    wall('w-a2-locked', { x: 0, y: 1500 }, { x: 5000, y: 1500 }, { typeId: 'type-wall-a' }),
    wall('w-b1-already', { x: 0, y: 3000 }, { x: 5000, y: 3000 }, { typeId: 'type-wall-b' }),
    opening('d-1', 'w-a1', 'door', 'type-door-a'),
  ])
  return runSteps(base, [
    { type: 'create_group', groupId: 'grp-target', name: 'Target' },
    { type: 'create_group', groupId: 'grp-hold', name: 'Hold' },
    { type: 'assign_elements_to_group', groupId: 'grp-hold', ids: ['w-a2-locked'] },
    { type: 'create_phase', phaseId: 'phase-clearing', name: 'Clearing', after: 'phase-existing' },
    { type: 'set_element_phases', ids: ['w-a1', 'w-a2-locked', 'd-1'], phaseCreated: 'phase-existing' },
    { type: 'set_element_phases', ids: ['w-b1-already'], phaseCreated: 'phase-clearing' },
    { type: 'lock_group', groupId: 'grp-hold', locked: true },
  ])
}

async function pickOption(testId: string, optionName: string | RegExp) {
  fireEvent.keyDown(screen.getByTestId(testId), { key: 'ArrowDown' })
  fireEvent.click(await screen.findByRole('option', { name: optionName }))
}

describe('ElementOrganizationFields: bulk phase reviews and exact class/type narrowing', () => {
  it('uses previewCreationPhase for Built in on a mixed selection and applies only to eligible records', async () => {
    const model = mixedModel()
    const submitted: Command[] = []
    const ids = ['w-a1', 'w-a2-locked', 'w-b1-already', 'd-1', L1]

    render(
      <ElementOrganizationFields
        model={model}
        ids={ids}
        canEdit
        blockedReason=""
        submit={(cmd) => {
          submitted.push(cmd)
          return null
        }}
      />,
    )

    // Even with a locked wall in the selection, Built in stays enabled for bulk review.
    expect(screen.getByTestId('element-phase-created')).not.toBeDisabled()
    await pickOption('element-phase-created', 'Clearing')

    const reviewBox = screen.getByTestId('element-phase-created-review')
    expect(reviewBox).toHaveTextContent('Applies to 2 of 5 selected.')
    expect(reviewBox).toHaveTextContent('3 skipped (1 locked, 1 unavailable or has no phase, 1 already built in "Clearing").')
    expect(reviewBox).toHaveTextContent('Group and Demolished in stay as they are.')
    expect(submitted).toHaveLength(0)

    fireEvent.click(within(reviewBox).getByRole('button', { name: 'Apply Built in change' }))
    expect(submitted).toEqual([
      { type: 'set_element_phases', ids: ['w-a1', 'd-1'], phaseCreated: 'phase-clearing' },
    ])
    expect(screen.getByTestId('element-phase-created-result')).toHaveTextContent('Built in change submitted for 2 of 5. 3 skipped.')
  })

  it('uses previewDemolitionPhase for Demolished in (including phase-order skips and clearing to null)', async () => {
    const model = mixedModel()
    const submitted: Command[] = []
    const ids = ['w-a1', 'w-a2-locked', 'w-b1-already', 'd-1', L1]

    render(
      <ElementOrganizationFields
        model={model}
        ids={ids}
        canEdit
        blockedReason=""
        submit={(cmd) => {
          submitted.push(cmd)
          return null
        }}
      />,
    )

    // Demolished in "Existing": w-b1-already was built in Clearing (later), so it is skipped for phase order.
    await pickOption('element-phase-demolished', 'Existing')
    const reviewBox = screen.getByTestId('element-phase-demolished-review')
    expect(reviewBox).toHaveTextContent('Applies to 2 of 5 selected.')
    expect(reviewBox).toHaveTextContent('1 locked')
    expect(reviewBox).toHaveTextContent('1 unavailable or has no phase')
    expect(reviewBox).toHaveTextContent('1 built after "Existing"')

    fireEvent.click(within(reviewBox).getByRole('button', { name: 'Apply Demolished in change' }))
    expect(submitted).toEqual([
      { type: 'set_element_phases', ids: ['w-a1', 'd-1'], phaseDemolished: 'phase-existing' },
    ])

    // Quick "Demolish in ..." button in bulk mode also opens the phase review rather than firing directly.
    fireEvent.click(screen.getByTestId('element-demolish'))
    expect(screen.getByTestId('element-phase-demolished-review')).toBeInTheDocument()
    expect(submitted).toHaveLength(1)

    // Selecting "Not demolished" on a selection with a demolished element reviews clearing to null.
    const withDemo = runSteps(model, [{ type: 'set_element_phases', ids: ['w-a1'], phaseDemolished: 'phase-clearing' }])
    const clearSubmitted: Command[] = []
    const { unmount } = render(
      <ElementOrganizationFields
        model={withDemo}
        ids={['w-a1', 'w-a2-locked', 'd-1']}
        canEdit
        blockedReason=""
        submit={(cmd) => {
          clearSubmitted.push(cmd)
          return null
        }}
      />,
    )
    fireEvent.click(screen.getByTestId('element-undemolish'))
    const clearReviews = screen.getAllByTestId('element-phase-demolished-review')
    const clearBox = clearReviews[clearReviews.length - 1]!
    expect(clearBox).toHaveTextContent('Applies to 1 of 3 selected.')
    expect(clearBox).toHaveTextContent('2 skipped (2 already not demolished).')
    fireEvent.click(within(clearBox).getByRole('button', { name: 'Apply Demolished in change' }))
    expect(clearSubmitted).toEqual([{ type: 'set_element_phases', ids: ['w-a1'], phaseDemolished: null }])
    unmount()
  })

  it('narrows by exact class or type id (never display label) and recomputes active group/phase reviews cleanly', async () => {
    const model = mixedModel()
    const submitted: Command[] = []
    const ids = ['w-a1', 'w-a2-locked', 'w-b1-already', 'd-1', L1]

    render(
      <ElementOrganizationFields
        model={model}
        ids={ids}
        canEdit
        blockedReason=""
        submit={(cmd) => {
          submitted.push(cmd)
          return null
        }}
      />,
    )

    // Start a Built in review over the whole mixed selection first.
    await pickOption('element-phase-created', 'Clearing')
    expect(screen.getByTestId('element-phase-created-review')).toHaveTextContent('Applies to 2 of 5 selected.')

    // Open the Scope dropdown: two types have the identical label "Standard Partition" but distinct exact typeIds.
    fireEvent.keyDown(screen.getByTestId('element-organization-scope'), { key: 'ArrowDown' })
    const typeAOption = await screen.findByRole('option', { name: /Standard Partition \(type-wall-a\) · 2/ })
    const typeBOption = await screen.findByRole('option', { name: /Standard Partition \(type-wall-b\) · 1/ })
    expect(typeAOption).toHaveAttribute('data-scope-key', 'type:type-wall-a')
    expect(typeBOption).toHaveAttribute('data-scope-key', 'type:type-wall-b')

    // Narrow to exact type-wall-a: active Built in review recomputes automatically over [w-a1, w-a2-locked] only!
    fireEvent.click(typeAOption)
    expect(screen.getByTestId('element-organization-scope-summary')).toHaveTextContent('Narrowed to type \u201cStandard Partition (type-wall-a)\u201d (2 of 5 selected).')
    const recomputed = screen.getByTestId('element-phase-created-review')
    expect(recomputed).toHaveTextContent('Applies to 1 of 2 in scope. 1 skipped (1 locked).')

    // Apply submits ONLY w-a1 (not d-1 and not w-b1-already).
    fireEvent.click(within(recomputed).getByRole('button', { name: 'Apply Built in change' }))
    expect(submitted).toEqual([
      { type: 'set_element_phases', ids: ['w-a1'], phaseCreated: 'phase-clearing' },
    ])

    // Now narrow to exact class Doors (arch.door) and apply a Group change: only d-1 is targeted.
    fireEvent.keyDown(screen.getByTestId('element-organization-scope'), { key: 'ArrowDown' })
    const doorOption = await screen.findByRole('option', { name: /Doors · 1/ })
    expect(doorOption).toHaveAttribute('data-scope-key', 'class:arch.door')
    fireEvent.click(doorOption)
    await pickOption('element-group', 'Target')
    const groupReview = screen.getByTestId('element-group-review')
    expect(groupReview).toHaveTextContent('Applies to 1 of 1 in scope. 0 skipped.')
    fireEvent.click(within(groupReview).getByRole('button', { name: 'Apply group change' }))
    expect(submitted[1]).toEqual({ type: 'assign_elements_to_group', groupId: 'grp-target', ids: ['d-1'] })
  })

  it('marks an open phase review stale when the model changes underneath it', async () => {
    const model = mixedModel()
    const ids = ['w-a1', 'd-1']
    const submit = jest.fn(() => null)
    const { rerender } = render(
      <ElementOrganizationFields model={model} ids={ids} canEdit blockedReason="" submit={submit} />,
    )

    await pickOption('element-phase-created', 'Clearing')
    expect(screen.getByTestId('element-phase-created-review')).toHaveTextContent('Applies to 2 of 2 selected.')

    const nextModel = runSteps(model, [{ type: 'create_phase', phaseId: 'phase-extra', name: 'Extra' }])
    rerender(<ElementOrganizationFields model={nextModel} ids={ids} canEdit blockedReason="" submit={submit} />)

    const staleBox = screen.getByTestId('element-phase-created-review')
    expect(staleBox).toHaveTextContent('The model or selection changed. Cancel and choose the phase again.')
    expect(within(staleBox).getByRole('button', { name: 'Apply Built in change' })).toBeDisabled()
  })

  it('keeps single-element editing immediate without showing the bulk scope control', async () => {
    const model = mixedModel()
    const submitted: Command[] = []

    render(
      <ElementOrganizationFields
        model={model}
        ids={['w-a1']}
        canEdit
        blockedReason=""
        submit={(cmd) => {
          submitted.push(cmd)
          return null
        }}
      />,
    )

    expect(screen.queryByTestId('element-organization-scope')).not.toBeInTheDocument()
    await pickOption('element-phase-created', 'Clearing')
    expect(submitted).toEqual([
      { type: 'set_element_phases', ids: ['w-a1'], phaseCreated: 'phase-clearing' },
    ])
  })
})
