/** @jest-environment node */
// Demolishing a wall in place changes no quantity, so an order for it had nothing to show or price.
import { deltaDigest, type BimElement } from '@permitzip/bim-kernel'
import { readQuantityDelta } from '../src/contracts/bim/change-orders/delta-read'

const partition = { level: 'Level 1', zone: 'Z1', discipline: 'architecture' }
const wall = (extra: object) => ({ id: 'w', kind: 'wall', version: 1, authoredRev: {}, partition, start: { x: 0, y: 0 }, end: { x: 3048, y: 0 }, thickness: 150, height: 3000, wallType: 'Partition', phaseCreated: 'phase-existing', ...extra }) as unknown as BimElement

it('shows a wall marked for demolition, and leaves the signed quantities as they were', async () => {
  const ends = { 1: { w: wall({}) }, 2: { w: wall({ version: 2, phaseDemolished: 'phase-new' }) } } as Record<number, Record<string, BimElement>>
  const reads = {
    changedBetween: async () => ['w'],
    stateAt: async (revision: number | 'head', ids: readonly string[]) => Object.fromEntries(ids.map((id) => [id, ends[revision as number]?.[id] ?? null])),
  }
  const read = await readQuantityDelta(reads, { kind: 'version_range', modelId: 'm', fromRevision: 1, toRevision: 2 }, { head: 2, onBranch: false, headNow: ends[2] })
  expect(read.reviewDeltas.map((d) => d.label)).toContain('+10 ft of walls to demolish')
  expect(read.reviewDeltas.every((d) => d.work === 'demolition')).toBe(true)
  expect(read.deltas).toEqual([])
  expect(read.digest).toBe(deltaDigest([]))
})
