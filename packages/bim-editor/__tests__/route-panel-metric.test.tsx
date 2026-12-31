/**
 * @jest-environment jsdom
 *
 * The Route panel in a metric model (#659): its sizes and height were
 * typed and shown in inches and feet whatever the model's units.
 * They now read and type in millimetres (a pipe by its DN). The choices are
 * still kept in inches and feet, so saved defaults and an imperial model are
 * unchanged.
 */
import { useState } from 'react'
import { asElementId, type RunSegment, type UnitSystem } from '@permitzip/bim-kernel'
import { fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_ROUTE, RoutePanel, routeSize, routeStartIn, type RouteChoices } from '../src/editor/RoutePanel'
import { routeChoicesLike } from '../src/editor/route-like'

let latest: RouteChoices = DEFAULT_ROUTE
function Harness({ start, units }: { start: RouteChoices; units: UnitSystem }) {
  const [choices, setChoices] = useState(start)
  latest = choices
  return <RoutePanel choices={choices} units={units} onChange={setChoices} systems={[]} levels={[]} levelId={null} onLevel={() => undefined} pointCount={0} finishBlocked={null} onFinish={() => undefined} onStop={() => undefined} />
}
const open = (patch: Partial<RouteChoices>, units: UnitSystem) => render(<Harness start={{ ...routeStartIn(DEFAULT_ROUTE, units), ...patch }} units={units} />)
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const value = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value

describe('the Route panel in a metric model', () => {
  it('opens on round millimetres and routes exactly what is typed', () => {
    open({}, 'metric')
    expect([value('Width (mm)'), value('Height (mm)')]).toEqual(['350', '250'])
    expect(screen.getByTestId<HTMLInputElement>('route-elevation').value).toBe('3000')
    type('Width (mm)', '400')
    expect(value('Width (mm)')).toBe('400')
    expect(routeSize(latest, 'metric')).toEqual({ shape: 'rect', width: 400, height: 250 })
  })

  it('keeps what is being typed, and says so when it reads as no size', () => {
    open({ shape: 'round' }, 'metric')
    type('Diameter (mm)', '0.2 m')
    expect(value('Diameter (mm)')).toBe('0.2 m')
    expect(routeSize(latest, 'metric')).toEqual({ shape: 'round', diameter: 200 })
    type('Diameter (mm)', 'wide')
    expect(value('Diameter (mm)')).toBe('wide')
    expect(screen.getByRole('alert').textContent).toBe('Give the duct diameter in millimetres.')
    type('Diameter (mm)', '')
    expect(value('Diameter (mm)')).toBe('')
  })

  it('takes a pipe by its DN', () => {
    open({ kind: 'pipe', system: 'new:sanitary', nominalIn: '3' }, 'metric')
    expect(value('Size (DN)')).toBe('80')
    type('Size (DN)', '100')
    expect(latest.nominalIn).toBe('4')
  })

  it('types heights in millimetres', () => {
    open({}, 'metric')
    fireEvent.change(screen.getByTestId('route-elevation'), { target: { value: '2450' } })
    expect(Number(latest.elevationFt) * 304.8).toBeCloseTo(2450, 3)
  })
})

it('an imperial model keeps inches, and feet', () => {
  open({}, 'imperial')
  expect([value('Width (in)'), value('Height (in)')]).toEqual(['14', '10'])
  expect(screen.getByTestId<HTMLInputElement>('route-elevation').value).toBe('10')
  type('Width (in)', '16')
  expect(latest.widthIn).toBe('16')
})

it('a size the person set is not replaced by the metric start', () => {
  const set = { ...DEFAULT_ROUTE, widthIn: '20' }
  expect(routeStartIn(set, 'metric').widthIn).toBe('20')
  expect(routeStartIn(routeStartIn(DEFAULT_ROUTE, 'metric'), 'imperial')).toEqual(DEFAULT_ROUTE)
})

it('copying a 400x200 duct keeps it 400x200', () => {
  const at = (x: number) => ({ x, y: 0, z: 2450 })
  const duct = { id: asElementId('d'), kind: 'run_segment', domain: 'duct', levelId: asElementId('L1'), systemId: asElementId('sa'), start: at(0), end: at(3000), size: { shape: 'rect', width: 400, height: 200 }, version: 0, authoredRev: {} } as RunSegment
  const like = routeChoicesLike(duct, DEFAULT_ROUTE)
  if (typeof like === 'string') throw new Error(like)
  expect(routeSize(like)).toEqual({ shape: 'rect', width: 400, height: 200 })
  expect(Number(like.elevationFt) * 304.8).toBeCloseTo(2450, 3)
})

it('blocks an unreadable route height without confusing it with an explicit zero', () => {
  open({}, 'metric')
  const height = screen.getByTestId('route-elevation')
  for (const text of ['wrong', '', ' ']) {
    fireEvent.change(height, { target: { value: text } })
    expect(routeSize(latest, 'metric')).toBe('Give the route height in millimetres.')
    expect(screen.getByRole('alert').textContent).toBe('Give the route height in millimetres.')
    expect(screen.getByTestId<HTMLButtonElement>('route-finish').disabled).toBe(true)
  }
  fireEvent.change(height, { target: { value: '0' } })
  expect(latest.elevationFt).toBe('0')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(routeSize(latest, 'metric')).toEqual({ shape: 'rect', width: 350, height: 250 })
  expect(typeof routeSize({ ...DEFAULT_ROUTE, elevationFt: ' ' })).toBe('string')
})

it('unit changes keep explicit sizes even when they equal a starting value', () => {
  const saved = { ...DEFAULT_ROUTE, widthIn: '14', heightIn: '9' }
  expect(routeStartIn(saved, 'metric')).toEqual(saved)
  const copied = { ...routeStartIn(DEFAULT_ROUTE, 'metric') }
  expect(routeStartIn(copied, 'imperial')).toEqual(copied)
})
