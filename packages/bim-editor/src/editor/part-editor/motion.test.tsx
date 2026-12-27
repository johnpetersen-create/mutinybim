import '@testing-library/jest-dom'
import { pickOption } from '../../../__tests__/fixtures/pick-option'
import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import {
  exampleFoldingLeaves, isPartModel3, partSweep, resolveDim, resolvePartModel,
  type PartTypeDefinition as Definition,
} from '@permitzip/bim-kernel'
import { MotionTools } from './MotionTools'
import { addGroup, endpoints, mechanism, motionDrivers, motionIssue, parentChoices, setJointKind } from './motion'

function panels(): Definition {
  const d = exampleFoldingLeaves()
  if (!d.model || !isPartModel3(d.model)) throw new Error('Missing fixture')
  const { bodies: _bodies, joints: _joints, closures: _closures, ...program } = d.model
  return { ...d, instanceParams: [], positions: [], model: { ...program, schema: 2 } }
}

test('one click adds a hinge, without replacing the solid program or promoting the source', () => {
  const def = panels()
  const first = addGroup(def, 'Door', ['first_leaf'], 'revolute')
  const m = mechanism(first.next)!
  expect(def.model).toHaveProperty('schema',2)
  expect(motionDrivers(setJointKind(first.next,first.id,'fixed'))).toEqual([])
  expect(m).toMatchObject({ schema: 3, bodies: [{ features: ['first_leaf'] }], joints: [{ kind: 'revolute', child: first.id }] })
  expect(m.features).toBe(def.model!.features)
  const named = endpoints(first.next, 'angle_1', 0, 90)
  expect(motionIssue(named)).toBeUndefined()
  const open = resolvePartModel(m,d => resolveDim(named,{ angle_1: 90 },d))
  expect(open.issues).toEqual([])
  expect(open.joints?.[0]?.value).toBe(90)
  expect(partSweep(named, {}, named.positions![2]!.sweep!)).toHaveProperty('bounds')
  expect(motionIssue(endpoints(first.next, 'angle_1',0,110))).toBeTruthy()
})

test('slide applies in millimeters and parent selector excludes descendants and self', () => {
  const first = addGroup(panels(), 'Slide', ['first_leaf'], 'prismatic')
  const second = addGroup(first.next, 'Handle', ['second_leaf'], 'fixed')
  const m = mechanism(second.next)!
  m.joints[1]!.parent = first.id
  expect(parentChoices(m,first.id)).toEqual([])
  const result = resolvePartModel(m,d => resolveDim(second.next,{ slide_1: 200 },d))
  expect(result.issues).toEqual([])
  expect(result.featureBounds.find(b => b.id === 'second_leaf')?.min[0]).toBeCloseTo(1400)
  expect(motionIssue(addGroup(first.next, 'Repeated', ['first_leaf'], 'fixed').next)).toMatch(/one body/)
})

test('rename an empty carrier without claiming its child’s solids or changing its joints', () => {
  const carrier = addGroup(panels(), 'Carrier', [], 'revolute')
  const leaf = addGroup(carrier.next, 'Leaf', ['first_leaf'], 'fixed')
  const model = mechanism(leaf.next)!
  model.joints[1]!.parent = carrier.id
  expect(motionIssue(leaf.next)).toBeUndefined()
  const change = jest.fn()
  render(<MotionTools def={leaf.next} change={change} />)
  fireEvent.click(screen.getByRole('button', { name: 'Edit group' }))
  fireEvent.change(screen.getByLabelText('Group name'), { target: { value: 'Pivot' } })
  fireEvent.click(screen.getByRole('button', { name: 'Update group' }))
  expect(change).toHaveBeenCalledWith({
    ...leaf.next, model: { ...model, bodies: [{ ...model.bodies[0], name: 'Pivot' }, model.bodies[1]] },
  })
})

test('closed-loop controls preserve solved joints and report travel through the free driver', () => {
  const def = exampleFoldingLeaves()
  expect(setJointKind(def,'second','prismatic')).toBe(def)
  const preview = jest.fn()
  const change = jest.fn()
  render(<MotionTools def={def} change={change} preview={preview} />)
  pickOption('Moving group', 'Second leaf')
  expect(screen.getByText(/controls this joint/)).toBeInTheDocument()
  expect(screen.getByRole('button',{name:'Slide'})).toBeDisabled()
  fireEvent.click(screen.getByRole('button',{name:/^Folded at the pivot/}))
  expect(preview).toHaveBeenLastCalledWith({fold_q:1})
  expect(change).not.toHaveBeenCalled()
})

test('group, preview, save positions and shorten the travel', () => {
  const preview = jest.fn()
  const save = jest.fn()
  function App() {
    const [d, set] = useState(panels)
    return <MotionTools def={d} preview={preview} change={d => { save(d); set(d) }} />
  }
  render(<App/>)
  const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button',{ name }))
  click('New group')
  fireEvent.click(screen.getByRole('checkbox',{name:/First leaf/}))
  click('Hinge')
  fireEvent.change(screen.getByLabelText('Preview motion'), {target:{value:40}})
  expect(preview).toHaveBeenLastCalledWith({angle_1:40})
  expect(save).toHaveBeenCalledTimes(1)
  click('Create closed, open and travel')
  click(/Travel travel/)
  const to = screen.getByLabelText('To°')
  fireEvent.change(to, {target:{value:75}})
  fireEvent.blur(to)
  const d = save.mock.calls.at(-1)![0] as Definition
  expect(d.positions?.[2]?.sweep).toMatchObject({ from:0, to:75, param:'angle_1' })
  expect(motionIssue(d)).toBeUndefined()
})

test('a deleted group is refused in plain words, and the panel moves on to one that still exists', () => {
  const first = addGroup(panels(), 'Door', ['first_leaf'], 'fixed')
  const both = addGroup(first.next, 'Flap', ['second_leaf'], 'fixed')
  expect(() => setJointKind(first.next, both.id, 'fixed')).toThrow('This moving group is no longer in the part.')
  expect(() => setJointKind(first.next, both.id, 'prismatic')).toThrow('This moving group is no longer in the part.')

  const change = jest.fn()
  const { rerender } = render(<MotionTools def={both.next} change={change} />)
  pickOption('Moving group', 'Flap')
  rerender(<MotionTools def={first.next} change={change} />)
  fireEvent.click(screen.getByRole('button', { name: 'Slide' }))
  expect(change).toHaveBeenCalledTimes(1)
  expect(mechanism(change.mock.calls[0]?.[0])?.joints).toMatchObject([{ child: first.id, kind: 'prismatic' }])
})
