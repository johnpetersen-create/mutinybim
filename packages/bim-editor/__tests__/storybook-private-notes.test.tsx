import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, GRAPH_DETERMINATIONS_FEATURE, readQuestionRecord, withUpgradePolicy, type BimElement, type Command, type ModelState, type Question } from '@permitzip/bim-kernel'
import { TooltipProvider } from '../src/ui/tooltip'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { ProvenanceStorybook } from '../src/editor/checklist/ProvenanceStorybook'
import { ProjectHubSurface } from '../src/editor/hub/ProjectHubSurface'
import { UnifiedStorybookBoard } from '../src/editor/hub/UnifiedStorybookBoard'

const EOR = { partyId: 'firm:mep-eor', text: 'Confirm the brace calculation before issue.' }
const GC = { partyId: 'firm:gc', text: 'Order the hanger kits early.' }
const DECISION = asElementId('det-1')

function modelWith(notes: { readonly privateNotes?: readonly { partyId: string; text: string }[]; readonly privateNote?: string }): ModelState {
  const decision: BimElement = {
    id: DECISION, kind: 'determination', version: 1, authoredRev: {}, partition: { level: 'project', zone: 'general', discipline: 'general' },
    determination: {
      subject: { kind: 'model' }, key: 'busway_height', title: 'Busway height', value: '10 ft', inputs: [], reasoning: 'Clears the containment.',
      publicNote: 'Busway at 10 ft.', decidedBy: 'A. Person', decidedAt: '2026-12-01T00:00:00Z', confidence: 'high', status: 'recorded', ...notes,
    },
  }
  return { modelId: 'notes', revision: asRevision(1), elements: { [DECISION]: decision }, connections: [], settings: DEFAULT_SETTINGS }
}

/** Opens the note editor on the decision as `readerPartyId`, runs `edit`, saves, and returns the decision as the model then holds it. */
function saveAs(readerPartyId: string | null, model: ModelState, edit: () => void) {
  let head = model
  const submit = jest.fn((command: Command) => {
    const r = executeCommand(head, command)
    if (!r.ok) return r.error.message
    head = r.model
    return null
  })
  render(
    <UnifiedStorybookBoard projectId="p" userId="u" authorName="Ana Reyes" model={model} lineageId="main" readerPartyId={readerPartyId} canEdit blockedReason="" submit={submit} onShowInModel={jest.fn()} onOpenSheet={jest.fn()} />,
  )
  fireEvent.click(screen.getByRole('button', { name: /notes/i }))
  edit()
  fireEvent.click(screen.getByRole('button', { name: 'Save Notes' }))
  const el = head.elements[DECISION]
  if (el?.kind !== 'determination') throw new Error('the decision is gone')
  return { decision: el.determination, submit }
}
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

test.each([null, '*'])('saving the public note in the %s view keeps every private note', (reader) => {
  const { decision } = saveAs(reader, modelWith({ privateNotes: [EOR, GC] }), () => {
    fireEvent.change(screen.getByDisplayValue('Busway at 10 ft.'), { target: { value: 'Busway at 10 ft 4 in.' } })
  })
  expect(decision.publicNote).toBe('Busway at 10 ft 4 in.')
  expect(decision.privateNotes).toEqual([EOR, GC])
})

test('the public view says where to edit a private note instead of showing an empty box', () => {
  saveAs(null, modelWith({ privateNotes: [EOR] }), () => {
    expect(screen.queryByLabelText(/private/i)).toBeNull()
    expect(screen.getByTestId('private-note-needs-party')).toHaveTextContent('choose another Privacy View')
  })
})

test('saving with nothing changed sends nothing', () => {
  const { submit } = saveAs(null, modelWith({ privateNotes: [EOR] }), () => {})
  expect(submit).not.toHaveBeenCalled()
})

test("a firm's own note can be changed, and cleared on purpose, without touching the other firm's", () => {
  const changed = saveAs(EOR.partyId, modelWith({ privateNotes: [EOR, GC] }), () => {
    expect(screen.getByLabelText(/Private/)).toHaveValue(EOR.text)
    type(/Private/, 'Brace calculation received.')
  })
  expect(changed.decision.privateNotes).toEqual([GC, expect.objectContaining({ partyId: EOR.partyId, text: 'Brace calculation received.' })])
  expect(changed.decision.publicNote).toBe('Busway at 10 ft.')
})

test('clearing a private note in its own view removes that note only', () => {
  const { decision } = saveAs(EOR.partyId, modelWith({ privateNotes: [EOR, GC] }), () => type(/Private/, ''))
  expect(decision.privateNotes).toEqual([GC])
})

test('a note written while all notes are shown is the project team\'s, under the real name, beside the firms\' notes', () => {
  const { decision } = saveAs('*', modelWith({ privateNotes: [EOR] }), () => {
    expect(screen.getByLabelText('Private note (Project team)')).toHaveValue('')
    type(/Private/, 'Ask the owner about access.')
  })
  expect(decision.privateNotes).toEqual([EOR, expect.objectContaining({ partyId: 'internal', text: 'Ask the owner about access.', updatedBy: 'Ana Reyes' })])
})

test("an older note with no party opens as the project team's, and editing it replaces it", () => {
  const { decision } = saveAs('*', modelWith({ privateNote: 'Old wording.' }), () => {
    expect(screen.getByLabelText(/Private/)).toHaveValue('Old wording.')
    type(/Private/, 'New wording.')
  })
  expect(decision.privateNote).toBeUndefined()
  expect(decision.privateNotes).toEqual([expect.objectContaining({ partyId: 'internal', text: 'New wording.' })])
})

test('the Hub opens on every private note, and lists only parties the model has notes for', () => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  Element.prototype.scrollIntoView ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
  const host = createLocalEditorHost({ authorityUrl: 'http://localhost:3100', token: 't', displayName: 'Ana Reyes' })
  const hub = (model: ModelState) => (
    <EditorHostProvider host={host}><TooltipProvider>
      <ProjectHubSurface projectId="p" projectName="P" model={model} section="storybook" onSectionChange={jest.fn()} canEdit blockedReason="" submit={() => null} selectedIds={[]}
        onShowInModel={jest.fn()} onOpenSheet={jest.fn()} onOpenView={jest.fn()} onOpenDialog={jest.fn()} />
    </TooltipProvider></EditorHostProvider>
  )
  const { unmount } = render(hub(modelWith({ privateNotes: [EOR, { partyId: 'firm:surveyor', text: 'Benchmark moved.' }] })))
  expect(screen.getByText(EOR.text)).toBeVisible()
  expect(screen.getByText('Benchmark moved.')).toBeVisible()
  const options = () => {
    fireEvent.keyDown(screen.getByTestId('hub-privacy-perspective-select'), { key: 'ArrowDown' })
    return screen.getAllByRole('option').map((o) => o.textContent)
  }
  expect(options()).toEqual(['All private notes', 'Project team', 'firm:mep-eor', 'firm:surveyor', 'Public (no private notes)'])
  unmount()
  render(hub(modelWith({})))
  expect(options()).toEqual(['All private notes', 'Project team', 'Public (no private notes)'])
})

test('Project Hub promotes only an answered RFI with text and does not credit the addressee', () => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  Element.prototype.scrollIntoView ??= () => {}
  const host = createLocalEditorHost({ authorityUrl: 'http://localhost:3100', token: 't', displayName: 'Ana Reyes' })
  const id = asElementId('rfi-1')
  const submit = jest.fn((_command: Command) => null)
  const hub = (status: Question['status'], answer?: unknown, canEdit = true) => {
    const question = readQuestionRecord({
      id, kind: 'question', type: 'question', version: 1, authoredRev: {}, number: 'RFI-1', status, ...(answer === undefined ? {} : { answer }),
      text: 'Which finish?', askOf: 'Design team', anchor: { elementIds: [DECISION] },
    })
    if (!question.ok) throw new Error(question.reason)
    const model = modelWith({})
    return (
      <EditorHostProvider host={host}><TooltipProvider>
        <ProjectHubSurface projectId="p" projectName="P" model={{ ...model, elements: { ...model.elements, [id]: question.value } }}
          section="coordination" onSectionChange={jest.fn()} canEdit={canEdit} blockedReason="Read only" submit={submit} selectedIds={[]}
          onShowInModel={jest.fn()} onOpenSheet={jest.fn()} onOpenView={jest.fn()} onOpenDialog={jest.fn()} />
      </TooltipProvider></EditorHostProvider>
    )
  }
  const button = () => screen.getByRole('button', { name: 'Promote → Decision' })
  const { rerender, unmount } = render(hub('open'))
  expect(button()).toBeDisabled()
  expect(screen.getByText('A decision needs an answer.')).toBeVisible()
  for (const prior of [
    hub('answered', '  '), hub('answered', 42), hub('assumed', 'Paint'), hub('withdrawn', 'Paint'),
    hub('declined', 'No'), hub('not_in_scope', 'No'), hub('answered', 'Paint', false),
  ]) {
    rerender(prior)
    expect(button()).toBeDisabled()
  }
  expect(submit).not.toHaveBeenCalled()
  rerender(hub('answered', '  Brushed steel.  '))
  fireEvent.click(button())
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'record_determination', value: 'Brushed steel.', decidedBy: 'Not recorded', publicNote: 'Promoted from RFI-1.',
    links: [expect.objectContaining({ relation: 'decided_from', target: { kind: 'question', id } })],
  }), expect.any(String))
  const command = submit.mock.calls[0]?.[0]
  if (!command) throw new Error("Expected an answered RFI to submit a decision")
  const model = modelWith({})
  const q: Question = {
    id, kind: 'question', type: 'question', version: 1, authoredRev: {}, number: 'RFI-1', status: 'answered',
    text: 'Which finish?', askOf: 'Design team', answer: ' Brushed steel. ', anchor: { elementIds: [DECISION] },
  }
  const apply = (source?: Question) => withUpgradePolicy(
    feature => feature === GRAPH_DETERMINATIONS_FEATURE,
    () => executeCommand(source ? { ...model, elements: { ...model.elements, [id]: source } } : model, command),
  )
  const recorded = apply(q)
  if (!recorded.ok) throw new Error(recorded.error.message)
  expect(recorded.ok).toBe(true)
  for (const change of [{ status: 'open' }, { answer: 'Paint' }, { version: 2 }] as const) {
    expect(apply({ ...q, ...change }).ok).toBe(false)
  }
  expect(apply().ok).toBe(false)
  unmount()
})

test('the Checklist shows notes saved for a party, with who each is for', () => {
  render(<ProvenanceStorybook model={modelWith({ privateNotes: [EOR, { partyId: 'internal', text: 'Team reminder.' }] })} />)
  const notes = screen.getAllByTestId(`storybook-private-note-${DECISION}`).map((n) => n.textContent)
  expect(notes).toEqual([`Private (firm:mep-eor)${EOR.text}`, 'Private (Project team)Team reminder.'])
  expect(screen.getByTestId('storybook-private-count')).toHaveTextContent('1 internal note')
})

test('hosted editors lose private drafts and can still save the public rationale', () => {
  const host = createLocalEditorHost({ authorityUrl: 'http://localhost:3100', token: 't', displayName: 'Ana Reyes' })
  const submit = jest.fn((_command: Command) => null)
  const model = modelWith({ privateNotes: [EOR], privateNote: 'Team only' })
  const hub = (visible: boolean) => (
    <EditorHostProvider host={host}><TooltipProvider>
      <ProjectHubSurface projectId="p" projectName="P" model={model} section="storybook" onSectionChange={jest.fn()}
        canEdit privateNotesVisible={visible} blockedReason="" submit={submit} selectedIds={[]}
        onShowInModel={jest.fn()} onOpenSheet={jest.fn()} onOpenView={jest.fn()} onOpenDialog={jest.fn()} />
    </TooltipProvider></EditorHostProvider>
  )
  const { rerender } = render(hub(true))
  fireEvent.click(screen.getByRole('button', { name: /notes/i }))
  type(/Private note/, 'Owner draft')
  rerender(hub(false))
  expect(screen.queryByTestId('hub-privacy-perspective-select')).toBeNull()
  expect(screen.getByText(/Only the model owner can see private notes/)).toBeVisible()
  expect(screen.queryByText(EOR.text)).toBeNull()
  expect(screen.queryByText('Team only')).toBeNull()
  expect(screen.queryByDisplayValue('Owner draft')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /notes/i }))
  expect(screen.queryByLabelText(/Private note/)).toBeNull()
  expect(screen.getByTestId('private-note-needs-party')).toHaveTextContent(/hidden for this account/)
  type(/Public Rationale/, 'Amended public note')
  fireEvent.click(screen.getByRole('button', { name: 'Save Notes' }))
  expect(submit.mock.calls[0]?.[0]).toEqual({ type: 'set_record_notes', recordId: DECISION, publicNote: 'Amended public note' })
  rerender(hub(true))
  fireEvent.click(screen.getByRole('button', { name: /notes/i }))
  expect(screen.getByLabelText('Private note (Project team)')).toHaveValue('Team only')
})

test('a withheld Checklist never counts or searches private text, even with a cached owner model', () => {
  const model = modelWith({ privateNotes: [GC] })
  const { rerender } = render(<ProvenanceStorybook model={model} />)
  fireEvent.click(screen.getByTestId('storybook-filter-private'))
  rerender(<ProvenanceStorybook model={model} privateNotesVisible={false} />)
  expect(screen.getByText(/Private notes are hidden/)).toBeVisible()
  expect(screen.queryByTestId('storybook-filter-private')).toBeNull()
  expect(screen.queryByTestId('storybook-private-count')).toBeNull()
  expect(screen.queryByText(GC.text)).toBeNull()
  expect(screen.getByText('Busway height')).toBeVisible()
  fireEvent.change(screen.getByPlaceholderText(/Search decisions/), { target: { value: 'hanger kits' } })
  expect(screen.queryByText('Busway height')).toBeNull()
})

test('a legacy team note is not copied into a different firm', () => {
  const { decision } = saveAs(GC.partyId, modelWith({ privateNote: 'Team only' }), () => {
    expect(screen.getByLabelText(/Private note/)).toHaveValue('')
    type(/Private note/, 'For the GC')
  })
  expect(decision.privateNote).toBe('Team only')
  expect(decision.privateNotes).toEqual([expect.objectContaining({ partyId: GC.partyId, text: 'For the GC' })])
})
