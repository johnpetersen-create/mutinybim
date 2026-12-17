/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useWorkspace, WorkspaceProvider } from '../src/editor/layout/Workspace'
import { LayoutSection } from '../src/editor/layout/LayoutSection'
import { ResizableSideRail } from '../src/editor/layout/ResizableSideRail'
import { revealControl } from '../src/editor/layout/reveal-control'
import { Input } from '../src/ui/input'
import { TooltipProvider } from '../src/ui/tooltip'

test.each(['#width', '#dimensions'])('revealing %s unfolds both the rail and the section and focuses the enabled field', async (selector) => {
  const { container } = render(
    <TooltipProvider>
      <ResizableSideRail side="right" title="Properties" surface="properties" defaultWidthPx={320} keepMounted>
        <LayoutSection surface="properties" id="size" title="Size" defaultCollapsed>
          <div id="dimensions">
            <Input aria-label="Fixed height" disabled />
            <Input aria-label="Width" id="width" />
          </div>
        </LayoutSection>
      </ResizableSideRail>
    </TooltipProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Collapse Properties' }))
  const target = container.querySelector<HTMLElement>(selector)!
  target.scrollIntoView = jest.fn()
  expect(screen.getByRole('complementary')).toHaveAttribute('data-collapsed', 'true')
  expect(screen.getByTestId('panel-section-size')).toHaveAttribute('data-collapsed', 'true')
  act(() => {
    expect(revealControl(container, selector)).toBe(true)
  })
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Width' })).toHaveFocus())
  expect(screen.getByRole('complementary')).toHaveAttribute('data-collapsed', 'false')
  expect(screen.getByTestId('panel-section-size')).toHaveAttribute('data-collapsed', 'false')
  expect(target.scrollIntoView).toHaveBeenCalledTimes(1)
})

test('a command cannot target another editor on the page', () => {
  const { container } = render(<div><Input id="width" /><div data-testid="other-editor" /></div>)
  expect(container.querySelector('#width')).toBeInTheDocument()
  expect(revealControl(screen.getByTestId('other-editor'), '#width')).toBe(false)
})

test('a command can reveal properties when the rail toggle lives in the workspace tray', async () => {
  function Tray() {
    const workspace = useWorkspace()
    return <div ref={workspace?.setInspector} />
  }
  const { container } = render(
    <TooltipProvider>
      <WorkspaceProvider>
        <Tray />
        <ResizableSideRail side="right" surface="properties" title="Properties" defaultWidthPx={320} defaultCollapsed keepMounted>
          <LayoutSection surface="properties" id="size" title="Size" defaultCollapsed>
            <Input aria-label="Width" id="width" />
          </LayoutSection>
        </ResizableSideRail>
      </WorkspaceProvider>
    </TooltipProvider>,
  )
  const target = container.querySelector<HTMLElement>('#width')!
  target.scrollIntoView = jest.fn()
  expect(screen.getByRole('button', { name: 'Show Properties' })).toBeVisible()
  act(() => { expect(revealControl(container, '#width')).toBe(true) })
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Width' })).toHaveFocus())
})
