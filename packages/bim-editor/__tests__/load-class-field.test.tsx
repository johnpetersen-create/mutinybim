import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { FIRST_PARTY_ADDONS } from '@permitzip/bim-first-party'
import { PackSet, contribute, definePack, withPackSet } from '@permitzip/bim-kernel/packs'
import { LOAD_CLASS_POINT } from '@permitzip/bim-pack-electrical'
import { continuousDefault, LoadClassField } from '../src/editor/part-editor/LoadClassField'

test('both part editors can show a pack class and retain its name if the pack is missing', () => {
  const pack = definePack({ id: 'evx', name: 'Charging', version: '1.0.0', kernel: '^1.11.0' }, [
    contribute(LOAD_CLASS_POINT, [{ id: 'ev_charging', label: 'EV charging', continuousByDefault: true }]),
  ])
  const change = jest.fn()
  const field = () => <LoadClassField id="load" value="ev_charging" change={change} />
  withPackSet(PackSet.create([...FIRST_PARTY_ADDONS, pack]), () => {
    const view = render(field())
    expect(screen.getByTestId('load')).toHaveTextContent('EV charging')
    expect(continuousDefault('ev_charging')).toBe(true)
    view.unmount()
  })
  withPackSet(PackSet.create(FIRST_PARTY_ADDONS), () => {
    render(field())
    expect(screen.getByTestId('load')).toHaveTextContent('ev_charging (unavailable)')
    expect(continuousDefault('lights')).toBe(true)
    expect(continuousDefault('motor')).toBe(false)
    expect(change).not.toHaveBeenCalled()
  })
})
