import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, type BimElement, type ModelState } from '@permitzip/bim-kernel'
import { ManageGroupsDialog } from '../src/editor/organization/ManageGroupsDialog'

/** The record an IFC import leaves is a note about the import, so the Groups dialog doesn't count it as an element. */
const common = { version: 0, authoredRev: {}, partition: { level: '*', zone: '*', discipline: 'architecture' } }
const part = { ...common, id: 'p1', kind: 'part' } as unknown as BimElement
const record = {
  ...common,
  id: 'imp.v1.import.0123456789abcdef',
  kind: 'ifc_import',
  label: 'Sample shell',
  provenance: { ifcReferenceId: 'ref', source: 'ver-1' },
  file: { digest: `sha384:${'0'.repeat(96)}`, schema: 'IFC4' },
} as unknown as BimElement
const modelOf = (...elements: BimElement[]): ModelState => ({ modelId: 'm', revision: 1, settings: DEFAULT_SETTINGS, connections: [], elements: Object.fromEntries(elements.map((el) => [el.id, el])) }) as unknown as ModelState

it.each([
  ['without', [part]],
  ['with', [part, record]],
])('counts one element in the default group %s the record', (_name, elements) => {
  render(<ManageGroupsDialog model={modelOf(...elements)} canEdit blockedReason="" submit={() => null} onClose={() => {}} />)
  expect(screen.getByText(/^1 element( ·|$)/)).toBeInTheDocument()
})
