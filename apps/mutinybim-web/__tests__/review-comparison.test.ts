import type { ModelState } from '@permitzip/bim-kernel'
import { comparisonContextAvailable, parseReviewComparison } from '../src/review-comparison'
import { parseReviewDetail, parseReviewPublicationRequest, parseReviewPublicationResponse, ReviewContextChanged } from '../src/model-reviews'

const part = { kind: 'part', typeId: 'catalog:unit@1', levelId: 'L1', position: { x: 120, y: 240 },
  offsetMm: 0, rotationDeg: 0, mark: 'Unit B', values: { serves: 'Server room', duty: 1 }, partition: { level: 'Ground', zone: 'Z1', discipline: 'mechanical' }, phaseCreated: 'phase-new' }
const published = { title: 'Standby option', summary: 'Review equipment access before deciding.', changes: [
  { id: 'unit-b', label: 'Standby unit B', rationale: 'Keep maintenance access visible.', after: part },
] }

test('only explicit selected fields survive transport, never records, commands, provenance or catalogs', () => {
  const input = { ...published, privateBranch: 'PRIVATE', commands: ['PRIVATE'], changes: [{
    ...published.changes[0], privateNotes: 'PRIVATE', before: { secret: 'PRIVATE' }, after: {
      ...part, partition: { ...part.partition, private: 'PRIVATE' }, provenance: { source: 'PRIVATE' }, links: { private: 'PRIVATE' }, authoredRev: { private: 'PRIVATE' },
      notes: 'PRIVATE', materialCatalog: { secret: 'PRIVATE' }, position: { x: 120, y: 240, secret: 'PRIVATE' },
    },
  }] }
  expect(parseReviewComparison(input)).toEqual(published)
  const detail = parseReviewDetail({ detailKey: 'current', revision: 7, sheet: { name: 'Plan', width: 100, height: 100 },
    markups: [{ shape: 'line', x1: 0, y1: 0, x2: 1, y2: 1 }], comparison: input }, { detailKey: 'current', revision: 7 })
  expect(detail.comparison).toEqual(published)
  expect(JSON.stringify(detail)).not.toContain('PRIVATE')
})

test('a published comparison can be read but cannot be confirmed in a sheet-only preview', () => {
  const key = 'R'.repeat(43)
  const input = { method: 'preview' as const, version: 'east', key, revision: 7 }
  const detail = { detailKey: key, revision: 7, sheet: { name: 'Plan', width: 100, height: 100 },
    markups: [{ shape: 'line', x1: 0, y1: 0, x2: 1, y2: 1 }] }
  const preview = { choice: { key, project: 'Hall', title: 'Plan', summary: 'Review access.', revision: 7 },
    detail, audience: [{ name: 'Studio', invited: true }], confirmation: 'P'.repeat(43) }
  expect(parseReviewPublicationResponse(preview, input)).toEqual(preview)
  const combined = { ...detail, comparison: published }
  expect(parseReviewDetail(combined, detail).comparison).toEqual(published)
  expect(() => parseReviewPublicationResponse({ ...preview, detail: combined }, input)).toThrow(ReviewContextChanged)
  const capable = { ...input, previewComparison: true as const }
  expect(parseReviewPublicationRequest(capable)).toEqual(capable)
  expect(parseReviewPublicationResponse({ ...preview, detail: combined }, capable)).toEqual({ ...preview, detail: combined })
  expect(() => parseReviewPublicationRequest({ ...input, previewComparison: false })).toThrow()
  expect(() => parseReviewPublicationRequest({ ...input, previewComparison: true, includeComparison: true })).toThrow()
  const consent = { method: "publish", version: input.version, key, revision: 7, confirmation: preview.confirmation, includeComparison: true }
  expect(parseReviewPublicationRequest(consent)).toEqual(consent)
  expect(() => parseReviewPublicationRequest({ ...consent, includeComparison: false })).toThrow()
})

test('unsupported records, duplicate targets, unbounded values and stale detail fail closed', () => {
  for (const after of [{ ...part, kind: 'drawing_item' }, { ...part, values: { nested: {} } }, { ...part, position: { x: Infinity, y: 0 } }]) {
    expect(() => parseReviewComparison({ ...published, changes: [{ ...published.changes[0], after }] })).toThrow()
  }
  expect(() => parseReviewComparison({ ...published, changes: [...published.changes, ...published.changes] })).toThrow()
  expect(() => parseReviewDetail({ detailKey: 'old', revision: 7, comparison: published }, { detailKey: 'current', revision: 7 })).toThrow()
})


test('the transport reference boundary accepts ordinary model context and withholds missing or deleted catalogs', () => {
  const comparison = parseReviewComparison(published)
  const model = { elements: {
    'catalog:unit@1': { kind: 'part_type' }, L1: { kind: 'level' },
    'phase-new': { kind: 'organization', entry: { type: 'phase' } },
  } } as unknown as ModelState
  expect(comparisonContextAvailable(comparison, model)).toBe(true)
  expect(comparisonContextAvailable(comparison, { ...model, elements: { ...model.elements, 'catalog:unit@1': undefined } } as unknown as ModelState)).toBe(false)
  expect(comparisonContextAvailable(comparison, { ...model, elements: { ...model.elements, L1: { kind: 'level', deleted: true } } } as unknown as ModelState)).toBe(false)
})
