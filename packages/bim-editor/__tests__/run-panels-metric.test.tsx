/**
 * @jest-environment jsdom
 *
 * The run and group panels in a metric model (#659): the title, the Size row,
 * the resize fields and the typed moves printed and read inches and feet
 * whatever `settings.unitSystem` said. A metric model now reads and types
 * millimetres for ducts and DN for pipes. An imperial model is unchanged.
 */
import { asRevision, DEFAULT_SETTINGS, type Command, type ModelState, type RunSize, type UnitSystem } from '@permitzip/bim-kernel'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { Log } from '../../bim-kernel/__tests__/a13a-fixtures'
import { GroupProperties } from '../src/editor/GroupProperties'
import type { SelectionSize } from '../src/editor/resize-scope'
import { RunProperties } from '../src/editor/RunProperties'
import { pipeFieldText, readPipeMm, readSizeMm, sizeFieldText } from '../src/editor/run-size-text'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'

const RECT: RunSize = { shape: 'rect', width: 400, height: 200 }
const PIPE_3IN: RunSize = { shape: 'pipe', nominalMm: 76.2, material: 'copper' }

function openRun(size: RunSize, units: UnitSystem) {
  const m = new Log({ modelId: 'run-panels', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS })
  m.ok({ type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 })
  m.ok({
    type: 'route_run', levelId: 'L1', idPrefix: 'r', domain: size.shape === 'pipe' ? 'pipe' : 'duct', size, elevationMm: 2400,
    system: size.shape === 'pipe' ? { id: 'cw', kind: 'domestic_cold_water', name: 'Cold water' } : { id: 'sa', kind: 'supply_air', name: 'Supply air' },
    points: [{ x: 0, y: 0 }, { x: 3000, y: 0 }],
  })
  const model: ModelState = { ...m.head, settings: { ...m.head.settings, unitSystem: units } }
  const element = model.elements['r-s1']
  if (element?.kind !== 'run_segment') throw new Error('expected a routed segment')
  const onResize = jest.fn<string | null, [string, RunSize]>(() => null)
  const onCommand = jest.fn<string | null, [Command]>(() => null)
  render(
    <EditorHostProvider host={createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })}>
      <TooltipProvider>
        <RunProperties element={element} model={model} canEdit onResize={onResize} onDelete={() => undefined} onCommand={onCommand} actorName="Test" />
      </TooltipProvider>
    </EditorHostProvider>,
  )
  const row = (name: string) => [...screen.getByTestId('run-properties').querySelectorAll('[data-slot="item-description"]')].find((n) => n.textContent === name)?.nextElementSibling?.textContent
  const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label)
  const resize = () => fireEvent.submit(screen.getByTestId('run-resize'))
  return { model, element, onResize, onCommand, row, field, resize }
}

describe('a selected duct', () => {
  it('reads and resizes in millimetres in a metric model', () => {
    const t = openRun(RECT, 'metric')
    expect(screen.getByText('400x200 supply air duct')).toBeTruthy()
    expect(t.row('Size')).toBe('400x200')
    expect(t.field('Width (mm)').value).toBe('400')
    expect(t.field('Height (mm)').value).toBe('200')
    fireEvent.change(t.field('Width (mm)'), { target: { value: '500' } })
    t.resize()
    expect(t.onResize).toHaveBeenCalledWith('r-s1', { shape: 'rect', width: 500, height: 200 })
  })

  it('narrows a 300 x 200 duct to 250, and the same duct reads in inches in an imperial model', () => {
    const size: RunSize = { shape: 'rect', width: 300, height: 200 }
    const metric = openRun(size, 'metric')
    fireEvent.change(metric.field('Width (mm)'), { target: { value: '250' } })
    metric.resize()
    expect(metric.onResize).toHaveBeenCalledWith('r-s1', { shape: 'rect', width: 250, height: 200 })
    document.body.innerHTML = ''
    const imperial = openRun(size, 'imperial')
    expect(imperial.element).toEqual(metric.element)
    expect([imperial.field('Width (in)').value, imperial.field('Height (in)').value]).toEqual(['11.81', '7.87'])
    imperial.resize()
    expect(imperial.onResize).toHaveBeenCalledWith('r-s1', size)
  })

  it('takes a written unit, and says what to type when it reads none', () => {
    const t = openRun(RECT, 'metric')
    fireEvent.change(t.field('Width (mm)'), { target: { value: '0.45 m' } })
    t.resize()
    expect(t.onResize).toHaveBeenLastCalledWith('r-s1', { shape: 'rect', width: 450, height: 200 })
    fireEvent.change(t.field('Width (mm)'), { target: { value: 'wide' } })
    t.resize()
    expect(t.onResize).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('run-resize-error').textContent).toBe('Enter a width and height in millimetres.')
  })

  it('keeps inches in an imperial model', () => {
    const t = openRun({ shape: 'rect', width: 355.6, height: 254 }, 'imperial')
    expect(screen.getByText('14"x10" supply air duct')).toBeTruthy()
    expect(t.field('Width (in)').value).toBe('14')
    fireEvent.change(t.field('Width (in)'), { target: { value: '16' } })
    t.resize()
    expect(t.onResize).toHaveBeenCalledWith('r-s1', { shape: 'rect', width: 406.4, height: 254 })
  })

  it('leaves the dimension that was not edited exactly as it was', () => {
    // 200 mm shows as 7.87 in; resizing the width alone used to make it 199.898 mm.
    const t = openRun(RECT, 'imperial')
    expect(t.field('Height (in)').value).toBe('7.87')
    fireEvent.change(t.field('Width (in)'), { target: { value: '16' } })
    t.resize()
    expect(t.onResize).toHaveBeenCalledWith('r-s1', { shape: 'rect', width: 406.4, height: 200 })
  })
})

describe('a selected pipe', () => {
  it('goes by its DN in a metric model', () => {
    const t = openRun(PIPE_3IN, 'metric')
    expect(t.row('Size')).toBe('DN80 copper')
    expect(t.field('Size (DN)').value).toBe('80')
    fireEvent.change(t.field('Size (DN)'), { target: { value: '50' } })
    t.resize()
    expect(t.onResize).toHaveBeenCalledWith('r-s1', { shape: 'pipe', nominalMm: 50.8, material: 'copper' })
  })

  it('goes by inches in an imperial one', () => {
    const t = openRun(PIPE_3IN, 'imperial')
    expect(t.row('Size')).toBe('3" copper')
    expect(t.field('Size (in)').value).toBe('3')
  })
})

describe('a typed move', () => {
  const east = (units: UnitSystem, unit: string, typed: string) => {
    const t = openRun(RECT, units)
    fireEvent.change(t.field(`Move east (${unit})`), { target: { value: typed } })
    fireEvent.submit(screen.getByTestId('run-move'))
    return t.onCommand.mock.calls[0]?.[0]
  }
  it('is in millimetres in a metric model', () => {
    expect(east('metric', 'mm', '-450')).toMatchObject({ type: 'drag_run', delta: { x: -450, y: 0, z: 0 } })
  })
  it('is in feet in an imperial one', () => {
    expect(east('imperial', 'ft', `-1'6"`)).toMatchObject({ type: 'drag_run', delta: { x: -457.2, y: 0, z: 0 } })
  })
  it('steps 150 mm in a metric model and 6 inches in an imperial one', () => {
    const metric = openRun(RECT, 'metric')
    fireEvent.click(within(screen.getByTestId('run-quick-move')).getByText('→ 150 E'))
    expect(metric.onCommand).toHaveBeenCalledWith(expect.objectContaining({ delta: { x: 150, y: 0, z: 0 } }))
    document.body.innerHTML = ''
    const imperial = openRun(RECT, 'imperial')
    fireEvent.click(within(screen.getByTestId('run-quick-move')).getByText('→ 6" E'))
    expect(imperial.onCommand).toHaveBeenCalledWith(expect.objectContaining({ delta: { x: 152.4, y: 0, z: 0 } }))
  })
})

describe('a group of runs', () => {
  const open = (domain: 'duct' | 'pipe', units: UnitSystem) => {
    const onResize = jest.fn<string | null, [SelectionSize, unknown]>(() => null)
    const summary = { domain, segments: 2, fittings: 1, parts: 0, lengthMm: 3000, flowEntering: null }
    render(<GroupProperties scope="run" count={3} totals={{ summary, pressure: [] } as never} canEdit onMove={() => null} onResize={onResize} onDelete={() => undefined} units={units} />)
    return onResize
  }
  it('resizes ducts in millimetres and pipes by DN in a metric model', () => {
    const duct = open('duct', 'metric')
    fireEvent.change(screen.getByLabelText('Width (mm)'), { target: { value: '400' } })
    fireEvent.change(screen.getByLabelText('Height (mm)'), { target: { value: '200' } })
    fireEvent.click(screen.getByTestId('group-resize'))
    expect(duct.mock.calls[0]?.[0]).toEqual({ shape: 'rect', width: 400, height: 200 })
    document.body.innerHTML = ''
    const pipe = open('pipe', 'metric')
    fireEvent.change(screen.getByLabelText('Pipe size (DN)'), { target: { value: '80' } })
    fireEvent.click(screen.getByTestId('group-resize'))
    expect(pipe.mock.calls[0]?.[0]).toEqual({ shape: 'pipe', nominalMm: 76.2 })
  })
  it('keeps inches in an imperial one', () => {
    const duct = open('duct', 'imperial')
    expect(screen.getByLabelText<HTMLInputElement>('Width (in)').value).toBe('14')
    fireEvent.click(screen.getByTestId('group-resize'))
    expect(duct.mock.calls[0]?.[0]).toEqual({ shape: 'rect', width: 355.6, height: 254 })
  })
})

describe('size text', () => {
  it('reads back every DN it shows', () => {
    for (const inches of [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 6, 8, 12]) {
      const mm = inches * 25.4
      expect(readPipeMm(pipeFieldText(mm, 'metric'), 'metric')).toBeCloseTo(mm, 3)
    }
    expect(readPipeMm('DN80', 'metric')).toBe(76.2)
    expect(readPipeMm('110', 'metric')).toBe(110)
    expect(readPipeMm('3"', 'metric')).toBe(76.2)
  })
  it('refuses nothing, zero and words', () => {
    for (const units of ['metric', 'imperial'] as const) {
      for (const typed of ['', '0', '-3', 'big']) {
        expect(readSizeMm(typed, units)).toBeNull()
        expect(readPipeMm(typed, units)).toBeNull()
      }
    }
    expect(sizeFieldText(406.4, 'metric')).toBe('406.4')
  })
})
