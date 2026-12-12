/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { Input } from '@permitzip/bim-ui'
import { Layers } from 'lucide-react'
import { useState } from 'react'
import { TooltipProvider } from '../src/ui/tooltip'
import { ResizableSideRail } from '../src/editor/layout/ResizableSideRail'
import { Ribbon } from '../src/editor/ribbon/Ribbon'
import { ToolSearchList } from '../src/editor/ribbon/ToolSearchList'
import { sameTabs } from '../src/editor/ribbon/stable-ribbon'
import type { RibbonTab } from '../src/editor/ribbon/types'

beforeAll(() => {
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  }
  if (!HTMLElement.prototype.hasPointerCapture) HTMLElement.prototype.hasPointerCapture = () => false
  if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = jest.fn()
})

const run = jest.fn()
const command = { id: 'level', label: 'New level', description: 'Add a level', icon: Layers, run }
const group = { id: 'datums', label: 'Datums', commands: [command, { ...command, id: 'plane', label: 'Plane' }] }
const model = { id: 'model', label: 'Model', groups: [group] }
const trade = (id: string): RibbonTab => ({ id, label: id, groups: [{ ...group, section: 'create' }] })
const tabs = [model, trade('One'), trade('Two')]

function Workspace() {
  const [tab, setTab] = useState('model')
  return <TooltipProvider><Ribbon tabs={tabs} value={tab} onValueChange={setTab} /></TooltipProvider>
}

test('a discipline chosen from the menu stays one click away when returning to Model', async () => {
  render(<Workspace />)
  expect(screen.queryByRole('tab', { name: 'Two' })).toBeNull()
  fireEvent.keyDown(screen.getByRole('button', { name: 'Disciplines' }), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Two' }))
  expect(screen.getByRole('tab', { name: 'Two' })).toHaveAttribute('aria-selected', 'true')
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Model' }), { button: 0 })
  expect(screen.getByRole('tab', { name: 'Two' })).toHaveAttribute('aria-selected', 'false')
  fireEvent.keyDown(screen.getByRole('button', { name: 'Datums' }), { key: 'ArrowDown' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'New level' }))
  expect(run).toHaveBeenCalledTimes(1)
})

test('memoization responds to a change in discipline grouping or keyboard hand-off', () => {
  expect(sameTabs([model], [{ ...model, groups: [{ ...group, section: 'create' }] }])).toBe(false)
  expect(sameTabs([model], [{ ...model, groups: [{ ...group, commands: [{ ...command, handsOffKeyboard: true }, group.commands[1]!] }] }])).toBe(false)
})

test.each([['left', '['], ['right', ']']] as const)('%s rail ignores typing and restores its contents from the collapsed strip', (side, key) => {
  render(<TooltipProvider>
    <ResizableSideRail side={side} title="Panel" surface={side} defaultWidthPx={280} keepMounted>
      <Input aria-label="Filter" defaultValue="Level 1" />
    </ResizableSideRail>
  </TooltipProvider>)
  const field = screen.getByRole('textbox')
  fireEvent.keyDown(field, { key })
  expect(field).toBeVisible()
  fireEvent.keyDown(window, { key })
  expect(screen.getByRole('complementary')).toHaveAttribute('data-collapsed', 'true')
  fireEvent.click(screen.getByRole('button', { name: 'Show Panel' }))
  expect(screen.getByRole('textbox')).toHaveValue('Level 1')
})

test('an exact disabled tool explains why it is unavailable without selecting a different command', () => {
  const choose = jest.fn()
  const commands = [{ ...command, disabledReason: 'Open a plan first' }, { ...command, id: 'series', label: 'New level series' }]
  render(<ToolSearchList tabs={[{ ...model, groups: [{ ...group, commands }] }]} quick={[]} onChosen={choose} onOpenChange={jest.fn()} onTab={jest.fn()} />)
  const search = screen.getByRole('combobox')
  fireEvent.change(search, { target: { value: 'New level' } })
  expect(screen.getByText('Open a plan first')).toBeVisible()
  expect(screen.queryByText('New level series')).toBeNull()
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(choose).not.toHaveBeenCalled()
  fireEvent.change(search, { target: { value: 'New lev' } })
  expect(screen.getByText('New level series')).toBeVisible()
})

test('labeled ribbon groups stay clear while compact groups keep keyboard help below the tools', async () => {
  render(<Workspace />)
  const groupButton = () => screen.getByRole('button', { name: 'Datums' })
  fireEvent.focus(groupButton())
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Collapse the ribbon to one row' }))
  fireEvent.focus(groupButton())
  const hint = await screen.findByRole('tooltip')
  expect(hint).toHaveTextContent('Datums')
  const content = hint.closest('[data-slot="tooltip-content"]')
  expect(content).toHaveAttribute('data-side', 'bottom')
  expect(content).toHaveClass('pointer-events-none')
  fireEvent.blur(groupButton())
  expect(screen.queryByRole('tooltip')).toBeNull()
})

test('crossing a ribbon tool on the way to the tabs cancels its pending hint', () => {
  jest.useFakeTimers()
  try {
    render(<Workspace />)
    const trigger = screen.getByRole('button', { name: 'Collapse the ribbon to one row' })
    fireEvent.pointerMove(trigger, { pointerType: 'mouse' })
    act(() => { jest.advanceTimersByTime(200) })
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.pointerLeave(trigger)
    act(() => { jest.advanceTimersByTime(600) })
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.pointerMove(trigger, { pointerType: 'mouse' })
    act(() => { jest.advanceTimersByTime(600) })
    expect(screen.getByRole('tooltip')).toBeVisible()
    fireEvent.pointerLeave(trigger)
    expect(screen.queryByRole('tooltip')).toBeNull()
  } finally {
    jest.useRealTimers()
  }
})
