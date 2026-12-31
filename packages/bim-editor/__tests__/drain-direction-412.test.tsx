/**
 * @jest-environment jsdom
 *
 * The slope form says which end a drain runs toward, from what it joins, and turns round one that falls backward (#412).
 */
import '@testing-library/jest-dom'
import '@permitzip/bim-pack-plumbing'
import { fireEvent, render, screen } from '@testing-library/react'
import type { BimElement, Command, RunSegment } from '@permitzip/bim-kernel'
import { DrainageBuilding, FT } from '../../bim-kernel/__tests__/drainage-fixtures'
import { RunHydraulics } from '../src/editor/plumbing/run/RunHydraulics'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'

const route = (idPrefix: string, more: object) => ({
  type: 'route_run', levelId: 'lvl-1', idPrefix, domain: 'pipe', elevationMm: -FT, ...('pumped' in more ? {} : { slopeInPerFt: 0.125 }),
  system: { id: 'san', kind: 'sanitary', name: 'Sanitary' }, size: { shape: 'pipe', nominalMm: 101.6, material: 'pvc' }, ...more,
}) as Command

function show(b: DrainageBuilding, id: string) {
  const sent: Command[] = []
  const element = b.head.elements[id] as RunSegment
  render(<EditorHostProvider host={createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })}>
    <RunHydraulics element={element} model={b.head} canEdit onCommand={(command) => { sent.push(command); return b.try(command) }} />
  </EditorHostProvider>)
  return sent
}

it('turns a backward branch round at the same slope', () => {
  const b = new DrainageBuilding()
  b.ok(route('main', { points: [{ x: 0, y: -20 * FT }, { x: 0, y: 20 * FT }] }))
  b.ok(route('br', { from: { kind: 'run_branch', segmentId: 'main-s1' }, points: [{ x: 0, y: 0 }, { x: 12 * FT, y: -12 * FT }] }))
  const s = b.head.elements['br-s1'] as RunSegment
  const joined = Math.hypot(s.start.x, s.start.y) < Math.hypot(s.end.x, s.end.y) ? 'start' : 'end'
  const free = joined === 'start' ? 'end' : 'start'
  b.head = { ...b.head, elements: { ...b.head.elements, [s.id]: { ...s, [free]: { ...s[free], z: 2 * s[joined].z - s[free].z } } as BimElement } }
  const sent = show(b, 'br-s1')
  expect(screen.getByTestId('pipe-drains-toward')).toHaveTextContent(`Northwest end (${joined})`)
  expect(screen.getByTestId('pipe-slope')).toHaveTextContent('It falls the other way now, and Set slope turns it round.')
  fireEvent.click(screen.getByRole('button', { name: 'Set slope' }))
  expect(sent).toEqual([{ type: 'set_slope', segmentId: 'br-s1', inPerFt: 0.125, flow: `toward_${joined}` }])
  const after = b.head.elements['br-s1'] as RunSegment
  expect(after[free].z).toBeGreaterThan(after[joined].z)
})

it('says so when only its own fall shows the way', () => {
  const b = new DrainageBuilding()
  b.ok(route('br', { points: [{ x: 0, y: 0 }, { x: 12 * FT, y: 0 }] }))
  show(b, 'br-s1')
  expect(screen.getByTestId('pipe-drains-toward')).toHaveTextContent('East end (end)')
  expect(screen.getByTestId('pipe-slope')).toHaveTextContent('Nothing it joins says which way it should drain.')
})

it('does not ask for a gravity minimum or direction on a pumped discharge', () => {
  const b = new DrainageBuilding()
  b.ok(route('pump', { pumped: true, points: [{ x: 0, y: 0 }, { x: 12 * FT, y: 0 }] }))
  show(b, 'pump-s1')
  expect(screen.queryByTestId('pipe-drains-toward')).toBeNull()
  expect(screen.getByTestId('pipe-slope')).toHaveTextContent('Pumped discharge')
  expect(screen.getByTestId('pipe-slope')).not.toHaveTextContent('needs at least')
})
