/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import {
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  REVIEW_ASSIGNMENTS_FEATURE,
  withUpgradePolicy,
  type ModelState,
  type ReviewAssignment,
} from '@permitzip/bim-kernel'
import type { SubmitCommand } from '../src/editor/views-sheets/types'
import { CodesGovernanceHubSection } from '../src/editor/hub/CodesGovernanceHubSection'
import { SheetLinkedRecords } from '../src/editor/views-sheets/SheetLinkedRecords'

function modelWithStoredAssignments(): ModelState {
  const base: ModelState = { modelId: 'm-gov-ra', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const a1: ReviewAssignment = {
    id: 'RA-01',
    scope: { phase: 'Phase 1 (Bldg A)', discipline: 'architecture', deliverable: 'plan' },
    reviewerOrganizationId: 'Campus owner team',
    reviewerRole: 'Lead plan reviewer',
    reviewer: { kind: 'person', provider: 'showcase', subject: 'reviewer-plan', displayName: 'Plan reviewer' },
    assignedOn: '2026-03-01',
  }
  const a2: ReviewAssignment = {
    id: 'RA-03',
    scope: { phase: 'Phase 2 (Bldg B DC)', discipline: 'architecture', deliverable: 'dh-plan' },
    reviewerOrganizationId: 'Campus owner team',
    reviewerRole: 'Data hall plan reviewer',
    reviewer: { kind: 'person', provider: 'showcase', subject: 'reviewer-dh', displayName: 'Data hall reviewer' },
    assignedOn: '2026-03-05',
  }
  const digest = 'sha512:' + '1'.repeat(128)
  const r1 = withUpgradePolicy((f) => f === REVIEW_ASSIGNMENTS_FEATURE, () =>
    executeCommand(base, {
      type: 'set_review_assignment',
      assignment: a1,
      arrivals: [{ id: 'T-01', assignmentId: 'RA-01', artifact: { sourceId: 'a101.pdf', revision: 'R1', digest }, arrivedOn: '2026-03-02' }],
      responses: [{ id: 'A-01', assignmentId: 'RA-01', arrivalId: 'T-01', responder: a1.reviewer, decidedOn: '2026-03-03', choice: 'accepted' }],
    }),
  )
  if (!r1.ok) throw new Error(r1.error.message)
  const r2 = withUpgradePolicy((f) => f === REVIEW_ASSIGNMENTS_FEATURE, () =>
    executeCommand(r1.model, {
      type: 'set_review_assignment',
      assignment: a2,
      arrivals: [{ id: 'T-03', assignmentId: 'RA-03', artifact: { sourceId: 'a151.pdf', revision: 'R1', digest }, arrivedOn: '2026-03-06' }],
      responses: [{
        id: 'A-02',
        assignmentId: 'RA-03',
        arrivalId: 'T-03',
        responder: { kind: 'person', provider: 'showcase', subject: 'deputy-dh', displayName: 'Deputy' },
        decidedOn: '2026-03-08',
        choice: 'accepted',
        delegationRef: 'DLG-01',
      }],
    }),
  )
  if (!r2.ok) throw new Error(r2.error.message)
  const r3 = executeCommand(r2.model, {
    type: 'create_sheet',
    sheetId: 'sheet-g902-deliverable-matrix',
    number: 'G-902',
    name: 'CAMPUS BEP DELIVERABLE MATRIX',
  })
  if (!r3.ok) throw new Error(r3.error.message)
  return r3.model
}

describe('Deliverable review assignments in the Editor Governance Hub', () => {
  it('renders stored assignments with honest unverified delegation badge and supports adding/removing via kernel commands', () => {
    const model = modelWithStoredAssignments()
    const submit = jest.fn<ReturnType<SubmitCommand>, Parameters<SubmitCommand>>(() => null)
    const openSheet = jest.fn()

    render(
      <CodesGovernanceHubSection
        model={model}
        codes={[]}
        responsibilities={[]}
        responsibilitiesState={{ status: 'ready', refreshing: false }}
        onReloadResponsibilities={() => {}}
        selectedElementIds={[]}
        canEdit
        onSubmitCommand={submit}
        onOpenDialog={() => {}}
        onShowInModel={() => {}}
        onFocusRecord={() => {}}
        g902="sheet-g902-deliverable-matrix"
        onOpenSheet={openSheet}
      />,
    )

    expect(screen.getByTestId('gov-review-assignments-count')).toHaveTextContent('2')
    expect(screen.getByTestId('gov-review-assignment-RA-01')).toHaveTextContent('Lead plan reviewer')
    expect(screen.getByTestId('gov-review-assignment-RA-03')).toHaveTextContent('Delegate (DLG-01) · host verification required')

    // Open G-902 link works
    fireEvent.click(screen.getByTestId('gov-open-g902-btn'))
    expect(openSheet).toHaveBeenCalledWith('sheet-g902-deliverable-matrix')

    // Add a new assignment
    fireEvent.click(screen.getByTestId('gov-add-review-assignment-btn'))
    fireEvent.change(screen.getByTestId('gov-ra-id'), { target: { value: 'RA-04' } })
    fireEvent.change(screen.getByTestId('gov-ra-deliverable'), { target: { value: 'loads' } })
    fireEvent.change(screen.getByTestId('gov-ra-role'), { target: { value: 'Mechanical reviewer' } })
    fireEvent.change(screen.getByTestId('gov-ra-org'), { target: { value: 'Owner MEP team' } })
    fireEvent.change(screen.getByTestId('gov-ra-subject'), { target: { value: 'rev-mech-1' } })
    fireEvent.change(screen.getByTestId('gov-ra-assigned-on'), { target: { value: '2026-03-12' } })
    fireEvent.click(screen.getByTestId('gov-ra-save-btn'))

    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'set_review_assignment',
        assignment: expect.objectContaining({
          id: 'RA-04',
          reviewerRole: 'Mechanical reviewer',
          reviewerOrganizationId: 'Owner MEP team',
          assignedOn: '2026-03-12',
        }),
      }),
      expect.stringContaining('RA-04'),
    )

    // Remove an existing assignment
    fireEvent.click(screen.getByTestId('gov-remove-review-assignment-RA-01'))
    expect(submit).toHaveBeenCalledWith(
      { type: 'remove_review_assignment', assignmentId: 'RA-01' },
      expect.stringContaining('RA-01'),
    )
  })

  it('links G-902 in SheetLinkedRecords to the Governance Hub review assignments view', () => {
    const model = modelWithStoredAssignments()
    const onOpen = jest.fn()
    render(
      <SheetLinkedRecords
        model={model}
        sheetId="sheet-g902-deliverable-matrix"
        onOpen={onOpen}
        onFocus={() => {}}
      />,
    )
    const linkBtn = screen.getByTestId('sheet-link-review-assignments')
    expect(linkBtn).toHaveTextContent('2 review assignments')
    fireEvent.click(linkBtn)
    expect(onOpen).toHaveBeenCalledWith('governance', 'review-assignments')
  })
})
