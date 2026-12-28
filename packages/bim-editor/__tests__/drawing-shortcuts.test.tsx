/** @jest-environment jsdom */
import { act, fireEvent, renderHook, render, screen } from '@testing-library/react'
import { useTrimAlignChords } from '../src/editor/trim-align-chord'
import { available, loadAliases, previewXml, useDrawingShortcuts, useShortcutSettings, serializeShortcuts, parseShortcutFile } from '../src/editor/drawing-shortcuts'
import { ShortcutDialog } from '../src/editor/ShortcutDialog'

const xml = `<Shortcuts>
  <ShortcutItem CommandName="Detail Line" Shortcuts="DL#AL"/>
  <ShortcutItem CommandName="Text" Shortcuts="TX#DL#TR"/>
  <ShortcutItem CommandName="Model Line" Shortcuts="LI"/>
  <ShortcutItem CommandName="Tag by Category; Tag by Category" CommandId="ID_BUTTON_TAG" Shortcuts="GT"/>
  <ShortcutItem CommandName="Tag All Not Tagged" Shortcuts="AT"/>
</Shortcuts>`

test('only offers supported, unambiguous drawing shortcuts', () => {
  expect(previewXml(xml)).toEqual({ matches: { TX: 'text', GT: 'tag', AT: 'tagAll' }, skipped: 5 })
  expect(() => previewXml('<invalid>')).toThrow()
  expect(() => previewXml('<!DOCTYPE x><x/>')).toThrow()
})

test('imports selectively, checks conflicts and keeps users separate', async () => {
  const { unmount } = render(<ShortcutDialog userId="one" close={jest.fn()} />)
  const file = { size: xml.length, arrayBuffer: async () => Buffer.from(xml) }
  fireEvent.change(screen.getByLabelText('Import shortcuts'), { target: { files: [file] } })
  fireEvent.click(await screen.findByText('Use TX'))
  expect(loadAliases('one')).toEqual({})
  fireEvent.click(screen.getByText('Save shortcuts'))
  expect(loadAliases('one')).toEqual({ TX: 'text' })
  unmount()
  render(<ShortcutDialog userId="one" close={jest.fn()} />)
  expect(loadAliases('two')).toEqual({})
  fireEvent.change(screen.getByLabelText('Tag'), { target: { value: 'tx' } })
  expect(screen.getByRole('alert').textContent).toContain('overlaps')
  fireEvent.change(screen.getByLabelText('Text'), { target: { value: '' } })
  fireEvent.change(screen.getByLabelText('Tag'), { target: { value: 'tt' } })
  fireEvent.click(screen.getByText('Save shortcuts'))
  expect(loadAliases('one')).toEqual({ TT: 'tag' })
})

test('preserves standalone T, handles enabled drawing chords and skips typing, modifiers and inactive views', () => {
  const run = jest.fn(() => true)
  const aliases = { DL: 'line', TG: 'tag', TA: 'tagAll' } as const
  const { rerender } = renderHook((scope: string | null) => useDrawingShortcuts(scope, aliases, run), { initialProps: 'plan' as string | null })
  const press = (key: string) => fireEvent.keyDown(window, { key })
  expect(press('t')).toBe(true)
  fireEvent.keyDown(window, { key: 't', repeat: true })
  expect(press('g')).toBe(false)
  press('t')
  press('a')
  fireEvent.keyDown(window, { key: 'd', shiftKey: true })
  press('l')
  press('d')
  press('l')
  press('t')
  fireEvent.keyDown(window, { key: 'g', ctrlKey: true })
  const input = document.body.appendChild(document.createElement('input'))
  fireEvent.keyDown(input, { key: 't' })
  fireEvent.keyDown(input, { key: 'a' })
  input.remove()
  rerender(null)
  press('t')
  press('g')
  expect(run.mock.calls).toEqual([['tag'], ['tagAll'], ['line']])
})

test('no default tag keys and different users can choose different pairs', () => {
  const run = jest.fn(() => true)
  const { rerender } = renderHook((bindings: ReturnType<typeof loadAliases>) => useDrawingShortcuts('plan', bindings, run), { initialProps: {} })
  const press = (key: string) => fireEvent.keyDown(window, { key })
  press('t')
  press('g')
  expect(run.mock.calls).toEqual([['text']])
  rerender({ TT: 'tag' })
  press('t')
  press('t')
  expect(run).toHaveBeenCalledWith('tag')
})

test('reserves existing single keys, immediate key prefixes and built-in pairs', () => {
  for (const key of ['F', 'H', 'M', 'FA', 'HT', 'MS', 'TR', 'CC', 'CS', 'AL', 'RF', 'RW', 'T']) {
    expect(available(key)).toBe(false)
  }
  expect(available('TG')).toBe(true)
  expect(available('TT')).toBe(true)
})

test('Text waits only when T starts a personal shortcut and cancels on escape, focus or view change', () => {
  jest.useFakeTimers()
  try {
    const run = jest.fn(() => true)
    const aliases = { TG: 'tag' } as const
    const { rerender } = renderHook((scope: string) => useDrawingShortcuts(scope, aliases, run), { initialProps: 'plan' })
    const press = (key: string) => fireEvent.keyDown(document.body, { key })
    press('t')
    press('g')
    jest.runOnlyPendingTimers()
    expect(run.mock.calls).toEqual([['tag']])
    press('t')
    press('Escape')
    jest.runOnlyPendingTimers()
    press('t')
    fireEvent.focusIn(document.body)
    jest.runOnlyPendingTimers()
    press('t')
    rerender('sheet')
    jest.runOnlyPendingTimers()
    expect(run).toHaveBeenCalledTimes(1)
    press('t')
    fireEvent.keyDown(document.body, { key: 't', repeat: true })
    jest.runOnlyPendingTimers()
    expect(run.mock.calls).toEqual([['tag'], ['text']])
  } finally {
    jest.useRealTimers()
  }
})

test('malformed preferences and unknown or reserved keys cannot run commands', () => {
  const key = 'mutinybim.drawingShortcuts.v1:corrupt'
  for (const value of ['{"S":"tagAll","SS":"tag"}', '{"G":"tagAll","Z":"tagAll"}', 'bad json', 'null', '[]', '5', '{"CS":"tagAll","Z":"unknown","S":true}']) {
    localStorage.setItem(key, value)
    expect(loadAliases('corrupt')).toEqual({})
  }
  localStorage.removeItem(key)
})

test('Trim consumes TR before a later shortcut listener can start delayed Text', () => {
  jest.useFakeTimers()
  try {
    const trim = jest.fn()
    const run = jest.fn(() => true)
    renderHook(() => useTrimAlignChords({ active: true, onTrimExtend: trim, onAlign: jest.fn() }))
    renderHook(() => useDrawingShortcuts('plan', { TG: 'tag' }, run))
    const press = (key: string) => fireEvent.keyDown(document.body, { key })
    press('t')
    press('r')
    jest.runOnlyPendingTimers()
    expect(trim).toHaveBeenCalledTimes(1)
    expect(run).not.toHaveBeenCalled()
    press('t')
    jest.runOnlyPendingTimers()
    press('t')
    press('g')
    expect(run.mock.calls).toEqual([['text'], ['tag']])
  } finally {
    jest.useRealTimers()
  }
})

test.each([['TG', 'G'], ['G', 'TG']])('prevents slow or partial sequences from falling through (%s and %s)', (first, second) => {
  render(<ShortcutDialog userId="overlap" close={jest.fn()} />)
  fireEvent.change(screen.getByLabelText('Tag'), { target: { value: first } })
  fireEvent.change(screen.getByLabelText('Tag all'), { target: { value: second } })
  const alert = screen.getByRole('alert').textContent
  expect(alert).toContain('Tag (')
  expect(alert).toContain('Tag all (')
  expect(screen.getByText('Save shortcuts').hasAttribute('disabled')).toBe(true)
  localStorage.setItem('mutinybim.drawingShortcuts.v1:overlap', '{"TG":"tag","G":"tagAll"}')
  expect(loadAliases('overlap')).toEqual({})
  localStorage.removeItem('mutinybim.drawingShortcuts.v1:overlap')
})

test('a different tab can update or clear the same user’s bindings without affecting another user', () => {
  const { result } = renderHook(() => [useShortcutSettings('tab-a').aliases, useShortcutSettings('tab-b').aliases])
  const key = 'mutinybim.drawingShortcuts.v1:tab-a'
  const newValue = '{"TG":"tag"}'
  localStorage.setItem(key, newValue)
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key, newValue })) })
  expect(result.current).toEqual([{ TG: 'tag' }, {}])
  localStorage.removeItem(key)
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key })) })
  expect(result.current).toEqual([{}, {}])
})

test('stale edits cannot overwrite updated shortcuts in another tab', () => {
  render(<ShortcutDialog userId="tabs" close={jest.fn()} />)
  fireEvent.change(screen.getByLabelText('Tag'), { target: { value: 'TG' } })
  const key = 'mutinybim.drawingShortcuts.v1:tabs'
  localStorage.setItem(key, '{"TT":"tag"}')
  fireEvent.click(screen.getByText('Save shortcuts'))
  expect(loadAliases('tabs')).toEqual({ TT: 'tag' })
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key })) })
  expect(screen.getByText('Save shortcuts').hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByText('Reload shortcuts'))
  expect(screen.getByDisplayValue('TT')).toBeTruthy()
  fireEvent.click(screen.getByText('Reset all'))
  expect(loadAliases('tabs')).toEqual({ TT: 'tag' })
  fireEvent.click(screen.getByText('Save shortcuts'))
  expect(loadAliases('tabs')).toEqual({})
})

test('portable settings load as a draft, and reject reserved or conflicting keys', async () => {
  const bindings = { TG: 'tag', TA: 'tagAll', DL: 'line' } as const
  const text = serializeShortcuts(bindings)
  expect(parseShortcutFile(text)).toEqual(bindings)
  for (const key of ['G', 'CS', 'H', 'TR', 'abc']) {
    expect(() => parseShortcutFile(serializeShortcuts({ TG: 'tag', [key]: 'text' }))).toThrow()
  }
  expect(() => parseShortcutFile('{"shortcuts":{"TT":"tag"}}')).toThrow()
  render(<ShortcutDialog userId="portable" close={jest.fn()} />)
  fireEvent.change(screen.getByLabelText('Import shortcuts'), {
    target: { files: [{ size: text.length, arrayBuffer: async () => Buffer.from(text) }] },
  })
  expect(await screen.findByDisplayValue('TG')).toBeTruthy()
  expect(loadAliases('portable')).toEqual({})
  fireEvent.click(screen.getByText('Save shortcuts'))
  expect(loadAliases('portable')).toEqual(bindings)
})

test('a conflicting older set remains editable and keeps unrelated shortcuts after repair', () => {
  const key = 'mutinybim.drawingShortcuts.v1:legacy'
  localStorage.setItem(key, '{"TG":"tag","G":"tagAll","DL":"line"}')
  expect(loadAliases('legacy')).toEqual({})
  render(<ShortcutDialog userId="legacy" close={jest.fn()} />)
  expect(screen.getByRole('alert').textContent).toContain('overlaps')
  expect(screen.getByText('Save shortcuts').hasAttribute('disabled')).toBe(true)
  fireEvent.change(screen.getByLabelText('Tag all'), { target: { value: 'TA' } })
  fireEvent.click(screen.getByText('Save shortcuts'))
  expect(loadAliases('legacy')).toEqual({ TG: 'tag', TA: 'tagAll', DL: 'line' })
  localStorage.removeItem(key)
})

test('unreadable storage cannot be replaced without an explicit reset and save', () => {
  const key = 'mutinybim.drawingShortcuts.v1:damaged'
  localStorage.setItem(key, 'bad json')
  render(<ShortcutDialog userId="damaged" close={jest.fn()} />)
  expect(screen.getByRole('alert').textContent).toContain('could not be read')
  expect(screen.getByText('Save shortcuts').hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByText('Reset all'))
  expect(localStorage.getItem(key)).toBe('bad json')
  fireEvent.click(screen.getByText('Save shortcuts'))
  expect(localStorage.getItem(key)).toBe('{}')
  localStorage.removeItem(key)
})
