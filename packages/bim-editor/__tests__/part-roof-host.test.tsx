// A part placed on, or seated from Properties on, one of our roofs. Only a slab was offered, so a rooftop unit's panel said none of our slabs was under it.
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, asRevision, builtinPartType, standsOnRow, type BimElement, type Command, type ModelState, type PartInstance } from '@permitzip/bim-kernel'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { PartSpaceProperties } from '../src/editor/PartSpaceProperties'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import { hostForPlacement } from '../src/editor/surface-point'

installFirstPartyAddOns()

const meta = { version: 0, authoredRev: {} }
const square = [{ x: 0, y: 0 }, { x: 9000, y: 0 }, { x: 9000, y: 9000 }, { x: 0, y: 9000 }]
const RTU = builtinPartType('builtin:rtu-5-ton@1')!
const model: ModelState = {
  modelId: 'roof-host', revision: asRevision(1), connections: [], settings: DEFAULT_SETTINGS,
  elements: Object.fromEntries([
    { ...meta, id: 'roof-level', kind: 'level', name: 'Roof', elevationMm: 4000 },
    { ...meta, id: 'roof-1', kind: 'architecture.roof', levelId: 'roof-level', outline: square, thicknessMm: 250, baseOffsetMm: 0, partition: { level: 'Roof', zone: '*', discipline: 'architecture' } },
    { ...meta, id: 'wall-1', kind: 'wall', start: square[0], end: square[1], thickness: 200, partition: { level: 'Roof', zone: '*', discipline: 'architecture' } },
    { ...meta, id: 'type-rtu', kind: 'part_type', definition: RTU.definition },
    { ...meta, id: 'rtu-1', kind: 'part', typeId: 'type-rtu', levelId: 'roof-level', position: { x: 4500, y: 4500 }, offsetMm: 0, rotationDeg: 0, mark: 'RTU-1', values: {} },
  ].map((el) => [el.id, el as unknown as BimElement])),
}

test('Properties offers the roof under a part and seats the part on it', () => {
  const sent: Command[] = []
  const local = createLocalEditorHost({ authorityUrl: 'ws://localhost:9000' })
  const host = { ...local, data: { ...local.data, codeAdoption: { read: async () => jsonAnswer({ adopted_codes: [] }) } } }
  render(<EditorHostProvider host={host}><TooltipProvider><PartSpaceProperties projectId="p" model={model} part={model.elements['rtu-1'] as PartInstance} type={RTU.definition} canEdit onCommand={(c) => { sent.push(c); return null }} /></TooltipProvider></EditorHostProvider>)
  expect(screen.getByLabelText('Our slab or roof under it')).toHaveTextContent('roof roof-1 on Roof')
  fireEvent.click(screen.getByTestId('part-host-seat'))
  expect(sent).toEqual([{ type: 'set_part_host', ids: ['rtu-1'], host: { kind: 'slab', elementId: 'roof-1' }, curbMm: null }])
})

test('Place records the roof pointed at as the host, with the typed height as its curb, and never a wall', () => {
  const hosted = (elementId: string) => hostForPlacement(
    { point: { x: 4500, y: 4500, z: 4250 }, normal: { x: 0, y: 0, z: 1 }, elementId } as Parameters<typeof hostForPlacement>[0],
    355.6, 'mechanical_equipment', (id) => standsOnRow(model.elements[id]) !== null, () => 'Linked model')
  expect(hosted('roof-1')).toEqual({ host: { kind: 'slab', elementId: 'roof-1' }, curbMm: 355.6 })
  expect(hosted('wall-1')).toBeNull()
})
