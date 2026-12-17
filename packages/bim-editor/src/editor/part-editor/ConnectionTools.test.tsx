import '@testing-library/jest-dom'
import { pickOption } from '../../../__tests__/fixtures/pick-option'
import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { connectorSchema, type PartConnector } from '@permitzip/bim-kernel'
import { ConnectionTools } from './ConnectionTools'

const inlet: PartConnector = {
  id:'inlet',label:'OA',domain:'duct',systemKind:'outside_air',direction:[1,0,0],widthAxis:[0,1,0],
  shape:'rect',width:{param:'neck'},height:240,position:[{param:'depth'},0,200],values:{'example.inlet':3},
}

function setup(connector = inlet, disabled = false) {
  const save = jest.fn()
  function App() {
    const [port,set] = useState(connector)
    return <ConnectionTools connector={port} disabled={disabled} params={[{name:'design',label:'Air volume',kind:'number'}]}
      change={next => { save(next); set(next) }} />
  }
  render(<App/>)
  fireEvent.click(screen.getByText(/Direction and flow/))
  return { save, current: () => connectorSchema.parse(save.mock.calls.at(-1)![0]) }
}

function type(label: string,value: string) {
  const field = screen.getByLabelText(label)
  fireEvent.change(field,{target:{value}})
  fireEvent.blur(field)
}

test('an inclined opening stays square when turned and retains location, size and add-on metadata', () => {
  const {current,save} = setup()
  type('Heading (°)','30')
  type('Tilt (°)','45')
  fireEvent.click(screen.getByText('Rotate 90°'))
  const port = current()
  const [x,y,z] = port.direction
  const [a,b,c] = port.widthAxis!
  expect(x).toBeCloseTo(Math.sqrt(3/8))
  expect(y).toBeCloseTo(Math.sqrt(1/8))
  expect(z).toBeCloseTo(Math.SQRT1_2)
  expect(x*a+y*b+z*c).toBeCloseTo(0)
  expect(c).toBeCloseTo(Math.SQRT1_2)
  expect(Math.hypot(a,b,c)).toBeCloseTo(1)
  expect(port).toMatchObject({position:inlet.position,width:inlet.width,values:inlet.values})
  type('Tilt (°)','135')
  expect(screen.getByRole('alert')).toHaveTextContent('90°')
  expect(save).toHaveBeenCalledTimes(3)
  fireEvent.click(screen.getByText('Top'))
  expect(current()).toMatchObject({direction:[0,0,1],widthAxis:[0,1,0]})
})

test('explicit vector entry normalizes input and rejects zero normals and parallel widths', () => {
  const {current,save} = setup()
  fireEvent.click(screen.getByText('Exact vectors'))
  const apply = () => fireEvent.click(screen.getByText('Apply vectors'))
  type('Direction Forward','0')
  apply()
  expect(save).not.toHaveBeenCalled()
  type('Direction Forward','3')
  type('Direction Left','4')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Specify width axis' }))
  apply()
  expect(screen.getByRole('alert')).toHaveTextContent('perpendicular')
  expect(save).not.toHaveBeenCalled()
  type('Width Left','0')
  type('Width Up','2')
  apply()
  expect(current()).toMatchObject({direction:[0.6,0.8,0],widthAxis:[0,0,1]})
})

test('flow is raw CFM or linked to a number parameter, with intake and role independent of orientation', () => {
  const {current} = setup()
  type('Connector label','Fresh air')
  type('Design flow (CFM)','1200')
  expect(current().flow).toBe(1200)
  pickOption('Link flow', 'Air volume')
  pickOption('Network role', 'Load')
  pickOption('Flow direction', 'Into part')
  pickOption('Weather protection', 'Screen')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Leave open by design' }))
  expect(current()).toMatchObject({label:'Fresh air',flow:{param:'design'},flowDirection:'in',role:'load',
    intake:'screen',openAsDesigned:true,direction:inlet.direction})
})

test('a pipe accepts GPM and inclined normals without a width axis', () => {
  const { current } = setup({id:'water',label:'Supply',domain:'pipe',systemKind:'domestic_cold_water',
    position:[0,0,0],direction:[0,0,1],shape:'round',diameter:25})
  fireEvent.click(screen.getByText('Down 45°'))
  type('Design flow (GPM)','1.25')
  expect(current().direction[2]).toBeCloseTo(-Math.SQRT1_2)
  expect(current().widthAxis).toBeUndefined()
  expect(current().flow).toBe(1.25)
  expect(screen.queryByText('Rotate 90°')).toBeNull()
})

test('view-only fields cannot edit a connector', () => {
  const {save} = setup(inlet,true)
  expect(screen.getByText('Top')).toBeDisabled()
  expect(screen.getByLabelText('Connector label')).toBeDisabled()
  expect(screen.getByRole('combobox', { name: 'Link flow' })).toBeDisabled()
  expect(screen.getByRole('checkbox', { name: 'Leave open by design' })).toBeDisabled()
  fireEvent.click(screen.getByText('Top'))
  expect(save).not.toHaveBeenCalled()
})
