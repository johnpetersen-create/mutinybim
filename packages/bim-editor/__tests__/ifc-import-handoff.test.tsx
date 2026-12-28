import { createHash } from 'node:crypto'
import { fireEvent, render, screen } from '@testing-library/react'
import { canonicalJson } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { importReportSchema } from '../src/contracts/building-model/ifc-import/contract'
import { ImportHandoff } from '../src/editor/ifc-import/ImportHandoff'
import { ifcHandoffReceipt } from '../src/editor/ifc-import/handoff'

const report = importReportSchema.parse({
  source: { id: 'ifc-ver-9', label: 'Client design title', disciplines: ['electrical'] }, converted: 3, stayLinked: 2,
  levelsAdded: [], classes: [], notes: ['Internal system design assumption'], summary: 'Client summary',
  objectEvidence: { total: 9, rows: [
    { outcome: 'converted', sourceId: 'native-guid', entity: 'IfcWall', name: 'Client private wall name', elementId: 'native-1', classLabel: 'Walls' },
    { outcome: 'converted', sourceId: 'different-guid', entity: 'IfcDoor', name: 'A named door', elementId: 'native-2', classLabel: 'Doors',
      openingGeometryChecks: [{ label: 'Width axis', sourceField: 'Measured direction', outcome: 'changed', sourceValue: { kind: 'angle', value: 45, unit: 'deg' },
        branchValue: { kind: 'angle', value: 0, unit: 'deg' } }] },
    { outcome: 'converted', sourceId: 'unread-field-guid', entity: 'IfcWall', name: null, elementId: 'native-3', classLabel: 'Walls',
      fieldChecks: [{ label: 'Fire rating', sourceField: 'Not read', outcome: 'unread', sourceValue: null, branchValue: null }] },
    { outcome: 'linked', sourceId: 'linked-guid', entity: 'IfcPipeSegment', name: 'Internal system name', reason: 'Missing material on client system' },
    { outcome: 'unreadable', sourceId: 'unknown-guid', entity: 'IfcCurtainWall', name: null, reason: 'Unsupported source body' },
  ] },
})

it('separates converted differences and reference objects without claiming unreported fidelity', () => {
  const receipt = ifcHandoffReceipt(report, 'proposal-9')
  expect(receipt).toMatchObject({ coverage: 'bounded_landing_evidence', sourceVersionId: 'ifc-ver-9', branchId: 'proposal-9',
    reportedObjects: 5, totalSourceObjects: 9, unlistedObjects: 4,
    counts: { native: 2, native_with_differences: 1, reference_only: 1, source_unreadable: 1 },
    classes: [{ sourceClass: 'IfcCurtainWall', source_unreadable: 1 }, { sourceClass: 'IfcDoor', native_with_differences: 1 },
      { sourceClass: 'IfcPipeSegment', reference_only: 1 }, { sourceClass: 'IfcWall', native: 2 }] })
  if (!receipt) throw new Error('Missing receipt')
  const { digest, ...body } = receipt
  expect(digest).toEqual(`sha256:${createHash('sha256').update(canonicalJson(body)).digest('hex')}`)
  const json = JSON.stringify(receipt)
  for (const withheld of ['Client', 'Internal', 'native-guid', 'native-1', 'Measured direction', 'Missing material', 'Unsupported source body']) {
    expect(json).not.toContain(withheld)
  }
  expect(ifcHandoffReceipt({ ...report, objectEvidence: { total: 9, rows: [...report.objectEvidence!.rows].reverse() } }, 'proposal-9')).toEqual(receipt)
  expect(ifcHandoffReceipt({ ...report, objectEvidence: undefined }, 'proposal-9')).toBeNull()
  expect(ifcHandoffReceipt({ ...report, objectEvidence: { total: 1, rows: report.objectEvidence!.rows } }, 'proposal-9')).toBeNull()
  expect(ifcHandoffReceipt(report, '')).toBeNull()
})

it.each(['light', 'dark'] as const)('shows bounded outcomes and the exact local file in %s', async (colorScheme) => {
  render(<MutinyThemeProvider colorScheme={colorScheme}><ImportHandoff report={report} branchId="proposal-9" /></MutinyThemeProvider>)
  const button = screen.getByRole('button', { name: 'Download handoff receipt' })
  expect(button.closest<HTMLElement>('[data-mutiny-root]')?.dataset.mutinyScheme).toEqual(colorScheme)
  expect(screen.getByText('Editable with reported differences: 1')).toBeVisible()
  expect(screen.getByText(/Evidence for 5 of 9 source objects/)).toBeVisible()
  fireEvent.click(screen.getByText('Source classes still linked or unreadable'))
  expect(screen.getByText('IfcPipeSegment: 1 reference only, 0 unreadable')).toBeVisible()
  expect(screen.getByText('IfcCurtainWall: 0 reference only, 1 unreadable')).toBeVisible()
  const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
  const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
  const create = jest.fn((_blob: Blob) => 'blob:ifc-handoff')
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() })
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe('ifc-proposal-handoff.json')
  })
  try {
    jest.useFakeTimers()
    fireEvent.click(button)
    jest.runOnlyPendingTimers()
  } finally {
    jest.useRealTimers()
    click.mockRestore()
    if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate)
    else Reflect.deleteProperty(URL, 'createObjectURL')
    if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke)
    else Reflect.deleteProperty(URL, 'revokeObjectURL')
  }
  const blob = create.mock.calls[0]?.[0]
  if (!blob) throw new Error('No handoff file')
  expect(blob.type).toBe('application/json')
  const contents = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reject
    reader.readAsText(blob)
  })
  expect(JSON.parse(contents)).toEqual(ifcHandoffReceipt(report, 'proposal-9'))
})

it('counts object differences once and leaves the storey ID and object names out of the handoff', () => {
  const sourceId = '0cHeCkStOrEyL1dQX3x8v1'
  const row = { outcome: 'converted', sourceId: 'wall-guid', entity: 'IfcWall', name: 'West privacy screen', elementId: 'wall-id', classLabel: 'Walls' }
  const storey = { field: 'storey', label: 'Building storey', sourceField: 'IFC containment', outcome: 'not-carried',
    sourceValue: { kind: 'global-id', value: sourceId }, branchValue: null }
  const changed = { field: 'class', label: 'IFC class', sourceField: 'Written entity', outcome: 'changed',
    sourceValue: { kind: 'ifc-entity', value: 'IfcWallStandardCase' }, branchValue: { kind: 'ifc-entity', value: 'IfcWall' } }
  for (const objectChecks of [[storey], [changed], [storey, changed]]) {
    const detailed = importReportSchema.parse({ ...report, objectEvidence: { rows: [{ ...row, objectChecks }], total: 1 } })
    const receipt = ifcHandoffReceipt(detailed, 'proposal-9')
    expect(receipt?.counts).toMatchObject({ native: 0, native_with_differences: 1 })
    expect(JSON.stringify(receipt)).not.toMatch(/privacy screen|0cHeCk|wall-guid|IFC containment/)
  }
})
