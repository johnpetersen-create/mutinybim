/** @jest-environment jsdom */
import { fireEvent, renderHook } from '@testing-library/react'
import { useDrawingShortcuts, type Aliases } from '../src/editor/drawing-shortcuts'
import { useTrimAlignChords } from '../src/editor/trim-align-chord'
import { useRoomChords } from '../src/editor/spaces/use-room-chords'
import { useCopyChord } from '../src/editor/copy-chord'

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { jest.useRealTimers() })

// Opening a drawing or saving preferences can install the drawing listener after the model.
describe.each(['model first', 'drawing first'])('%s', order => {
  function setup(aliases: Aliases) {
    const calls: string[] = []
    const model = () => renderHook(() => {
      useTrimAlignChords({ active: true, onTrimExtend: () => calls.push('TR'), onAlign: () => calls.push('AL') })
      useRoomChords({ active: true, run: chord => calls.push(chord) })
      useCopyChord({ active: true, onCopy: () => calls.push('CC') })
    })
    const drawing = () => renderHook(() => useDrawingShortcuts('plan', aliases, action => {
      calls.push(action)
      return true
    }))
    for (const mount of order === 'model first' ? [model, drawing] : [drawing, model]) mount()
    return (keys: string) => {
      for (const key of keys) fireEvent.keyDown(document.body, { key })
      jest.runOnlyPendingTimers()
      return calls
    }
  }

  it.each([
    ['tr', 'TA', 'TR'],
    ['tra', 'TA', 'TR'],
    ['alx', 'AX', 'AL'],
    ['rwx', 'RX', 'room_from_walls'],
    ['rfx', 'RX', 'find_from_walls'],
    ['ccx', 'CX', 'CC'],
  ])('%s never runs a stale Text or Tag All command', (keys, alias, expected) => {
    expect(setup({ [alias]: 'tagAll' })(keys)).toEqual([expected])
  })

  it.each(['TG', 'TT'])('%s cannot leave Trim armed and a fresh TR still works', alias => {
    const press = setup({ [alias]: 'tag' })
    expect(press(alias.toLowerCase() + 'r')).toEqual(['tag'])
    expect(press('tr')).toEqual(['tag', 'TR'])
  })

  it('the second key of Trim cannot start a room command', () => {
    expect(setup({ TG: 'tag' })('trw')).toEqual(['TR'])
  })
})
