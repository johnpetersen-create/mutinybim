import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { builtinPartTypes, type PartConnector } from '@permitzip/bim-kernel'
import { RATED_VOLTAGES_KEY as key } from '@permitzip/bim-pack-electrical'
import type { CatalogEntry } from '../src/editor/model-session'
import { EditCatalogPart } from '../src/editor/parts-list/EditCatalogPart'
import { ElectricalConnectorFields } from '../src/editor/part-editor/ElectricalConnectorFields'
import { voltageEdit, voltageText } from '../src/editor/part-editor/VoltageField'

jest.mock('../src/contracts/bim/part-geometry', () => ({ initPartGeometry: () => new Promise(() => {}) }))

const connector: PartConnector = {
  id: 'power', domain: 'electrical', systemKind: 'power', shape: 'none', label: 'Feed',
  position: [0,0,0], direction: [0,0,1], voltage: 230, poles: 2,
  values: { [key]: '208/230', 'firm.circuit': 'MEP' },
}
const input = () => screen.getByLabelText('Voltage (V)')
const edit = (value: string) => {
  fireEvent.change(input(), { target: { value } })
  fireEvent.blur(input())
}

test('power editor accepts a list and clears it when relinking voltage to a numeric parameter', () => {
  const onChange = jest.fn()
  render(<ElectricalConnectorFields disabled={false} onChange={onChange} connector={connector}
    params={[{ name: 'line', label: 'Line voltage', kind: 'number', unit: 'v' }]} />)
  expect(input()).toHaveValue('208/230')
  fireEvent.blur(input())
  expect(onChange).not.toHaveBeenCalled()
  edit('230 / 208 / 220 / 220 V')
  expect(onChange).toHaveBeenCalledWith({ voltage: 230, values: { [key]: '208/220/230', 'firm.circuit': 'MEP' } })
  fireEvent.keyDown(screen.getByLabelText('Link Voltage (V) to parameter'), { key: 'Enter' })
  fireEvent.keyDown(screen.getByRole('option', { name: 'Line voltage' }), { key: 'Enter' })
  expect(onChange).toHaveBeenLastCalledWith({ voltage: { param: 'line' }, values: { 'firm.circuit': 'MEP' } })
})

test('the catalog validates ratings and saves a copy without dropping connector metadata', () => {
  const source = builtinPartTypes().find(t => t.id === 'builtin:duplex-receptacle@1')!
  const definition = { ...source.definition, connectors: [{ ...source.definition.connectors[0]!, voltage: 230, values: connector.values }] }
  const save = jest.fn((_entry: CatalogEntry) => null)
  render(<EditCatalogPart entry={{ typeId: source.id, definition, inModel: false, categoryLabel: 'Electrical' }} onSave={save} onClose={jest.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Connections' }))
  const button = screen.getByRole('button', { name: 'Save copy' })
  expect(input()).toHaveValue('208/230')
  edit('208/')
  expect(button).toBeDisabled()
  expect(input()).toHaveAttribute('aria-invalid', 'true')
  fireEvent.keyDown(input(), { key: 'Escape' })
  expect(input()).toHaveValue('208/230')
  edit('24/48')
  fireEvent.click(button)
  expect(save.mock.calls[0]?.[0].definition.connectors[0]).toMatchObject({ voltage: 48, values: { [key]: '24/48', 'firm.circuit': 'MEP' } })
  expect(input()).toHaveValue('24/48')
  edit('120')
  fireEvent.click(button)
  expect(save.mock.calls[1]?.[0].definition.connectors[0]?.values).toEqual({ 'firm.circuit': 'MEP' })
  expect(definition.connectors[0]?.values?.[key]).toBe('208/230')
})

test('invalid rating lists cannot turn into arithmetic expressions or silently change the nameplate', () => {
  for (const bad of ['208/', '0', '-120', '208 / -240', '208//230', '208 / NaN', '120/10000', 'Infinity']) {
    expect(voltageEdit(bad, connector, [])).toHaveProperty('error')
  }
  expect(voltageText({ voltage: 480, values: { [key]: '208/230/480' } })).toBe('208/230/480')
  expect(voltageEdit('208/208', { ...connector, values: { [key]: '208/230' } }, [])).toEqual({ patch: { voltage: 208, values: undefined } })
})

test('the voltage list cannot sort phase and frequency into additional voltage ratings', () => {
  for (const plate of ['208/230/3/60', '208 / 1 / 50', '208/230/3', '208/230/3/400']) {
    expect(voltageEdit(plate, connector, [])).toHaveProperty('error')
  }
  expect(voltageText({ voltage: 230, values: { [key]: '208/230/3/60' } })).toBe('208/230')
  expect(voltageEdit('48/24', connector, [])).toMatchObject({ patch: { voltage: 48, values: { [key]: '24/48' } } })
})
