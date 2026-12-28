import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { DEFAULT_SETTINGS, type ModelState } from '@permitzip/bim-kernel'
import { BUILTIN_FIRM_DECISION_TEMPLATES } from '@permitzip/bim-library'
import { createLocalDataHost } from '../src/host/local-data'
import { UnifiedStorybookBoard } from '../src/editor/hub/UnifiedStorybookBoard'
import { DocumentFingerprint } from '../src/editor/hub/DocumentFingerprint'
import { webcrypto } from 'node:crypto'

const model: ModelState = {
  modelId: 'real', elements: {}, settings: DEFAULT_SETTINGS, connections: [], revision: 0 as ModelState['revision'],
}
const props = {
  projectId: 'project', userId: 'engineer', authorName: 'Ana Reyes', model, lineageId: 'main', readerPartyId: 'party',
  canEdit: true, blockedReason: '', submit: jest.fn(), onShowInModel: jest.fn(), onOpenSheet: jest.fn(),
}
const library = () => {
  fireEvent.click(screen.getByTestId('toggle-firm-decision-library'))
  return within(screen.getByTestId('firm-decision-library-drawer'))
}

afterEach(() => localStorage.clear())

test('the host opts into showcase decisions explicitly and real projects never inherit them', () => {
  localStorage.setItem('mutinybim.firm-decision-library.v1', JSON.stringify(BUILTIN_FIRM_DECISION_TEMPLATES))
  const showcase = createLocalDataHost(undefined, undefined, { showcaseSeed: true })
  const { rerender } = render(<UnifiedStorybookBoard {...props} sampleTemplates={showcase.sampleDecisionTemplates} />)
  expect(library().getAllByText('Example')).toHaveLength(4)
  rerender(<UnifiedStorybookBoard {...props} sampleTemplates={createLocalDataHost().sampleDecisionTemplates} />)
  expect(library().getByText(/No saved templates/)).toBeVisible()
  expect(screen.queryByText(/Overhead Busway Topology/)).toBeNull()
  expect(screen.queryByText('Stamp into Project')).toBeNull()
  expect(localStorage.getItem('mutinybim.firm-decision-library.v1')).toBeTruthy()
  expect(props.submit).not.toHaveBeenCalled()
})

test('saved templates and notes never follow a change in project, account or privacy perspective', () => {
  const key = 'mutinybim.firm-decision-library.v2.' + JSON.stringify([false, props.userId, props.projectId, props.readerPartyId])
  const template = { ...BUILTIN_FIRM_DECISION_TEMPLATES[0], name: 'My custom template', firmPrivateNote: 'Confidential' }
  localStorage.setItem(key, JSON.stringify([template, { bad: true }]))
  const { rerender } = render(<UnifiedStorybookBoard {...props} />)
  expect(library().getByText('My custom template')).toBeVisible()
  expect(screen.getByText(/Confidential/)).toBeVisible()
  for (const change of [{ readerPartyId: null }, { userId: 'someone-else' }, { projectId: 'other' }]) {
    rerender(<UnifiedStorybookBoard {...props} {...change} />)
    expect(library().getByText(/No saved templates/)).toBeVisible()
    expect(screen.queryByText(/Confidential/)).toBeNull()
  }
})

test('the all-notes view keeps templates saved in the view the Hub used to open in', () => {
  const template = { ...BUILTIN_FIRM_DECISION_TEMPLATES[0], name: 'Saved earlier', firmPrivateNote: 'Firm only' }
  localStorage.setItem('mutinybim.firm-decision-library.v2.' + JSON.stringify([false, props.userId, props.projectId, 'firm:mep-eor']), JSON.stringify([template]))
  const submit = jest.fn(() => null)
  render(<UnifiedStorybookBoard {...props} readerPartyId="*" submit={submit} />)
  const drawer = library()
  expect(drawer.getByText('Saved earlier')).toBeVisible()
  fireEvent.click(drawer.getByText('Stamp into Project'))
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    privateNotes: [expect.objectContaining({ partyId: 'firm:mep-eor', text: 'Firm only' })],
  }), expect.anything())
})

test('a stamped decision and its private note carry the name of the person who stamped it', () => {
  const template = { ...BUILTIN_FIRM_DECISION_TEMPLATES[0], name: 'My custom template', firmPrivateNote: 'Confidential' }
  localStorage.setItem('mutinybim.firm-decision-library.v2.' + JSON.stringify([false, props.userId, props.projectId, '*']), JSON.stringify([template]))
  const submit = jest.fn(() => null)
  render(<UnifiedStorybookBoard {...props} readerPartyId="*" submit={submit} />)
  fireEvent.click(library().getByText('Stamp into Project'))
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    decidedBy: 'Ana Reyes', privateNotes: [expect.objectContaining({ partyId: 'internal', text: 'Confidential', updatedBy: 'Ana Reyes' })],
  }), expect.anything())
})

test('the seal record needs a real file, issue number, title and signer and records the current branch', async () => {
  const submit = jest.fn()
  render(<UnifiedStorybookBoard {...props} lineageId="option-a" submit={submit} />)
  fireEvent.click(screen.getByTestId('toggle-seal-deliverable'))
  const record = screen.getByText('Record PE Seal')
  expect(record).toBeDisabled()
  for (const label of ['Issue number','Deliverable title','Sealed by']) {
    const input = screen.getByLabelText(label)
    expect(input).toHaveValue('')
    fireEvent.change(input, { target: { value: 'Synthetic fixture' } })
  }
  expect(record).toBeDisabled()
  Object.defineProperty(window.crypto, 'subtle', { configurable: true, value: webcrypto.subtle })
  try {
    const file = { name: 'demo.pdf', size: 3, arrayBuffer: async () => Uint8Array.from([97,98,99]) }
    fireEvent.change(screen.getByLabelText('Sealed file'), { target: { files: [file] } })
    const digest = 'sha384:cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7'
    expect(await screen.findByText(digest)).toBeVisible()
    fireEvent.click(record)
    expect(submit.mock.calls[0][0].artifact).toMatchObject({ contentDigest: digest, lineageId: 'option-a', sealedBy: 'Synthetic fixture' })
  } finally {
    Reflect.deleteProperty(window.crypto, 'subtle')
  }
})

test('an empty evidence file cannot produce a digest', () => {
  render(<DocumentFingerprint algorithm="SHA-256" label="Evidence">{f => f?.digest}</DocumentFingerprint>)
  fireEvent.change(screen.getByLabelText('Evidence'), { target: { files: [new File([], 'example.pdf')] } })
  expect(screen.getByText('Choose a nonempty file.')).toBeVisible()
})

test('stamping on a hosted copy that withholds private notes only sends public fields', () => {
  const template = { ...BUILTIN_FIRM_DECISION_TEMPLATES[0], name: 'Public template', firmPrivateNote: 'Confidential' }
  localStorage.setItem('mutinybim.firm-decision-library.v2.' + JSON.stringify([false, props.userId, props.projectId, null]), JSON.stringify([template]))
  const submit = jest.fn(() => null)
  render(<UnifiedStorybookBoard {...props} readerPartyId="*" privateNotesVisible={false} submit={submit} />)
  fireEvent.click(library().getByText('Stamp into Project'))
  expect(screen.queryByText(/Confidential/)).toBeNull()
  expect(submit).toHaveBeenCalledWith(expect.not.objectContaining({ privateNotes: expect.anything() }), expect.anything())
})
