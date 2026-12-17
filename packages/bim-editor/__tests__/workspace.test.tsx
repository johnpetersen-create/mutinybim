import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { TooltipProvider } from '../src/ui/tooltip'
import { ResizableSideRail } from '../src/editor/layout/ResizableSideRail'
import { FocusButton, WorkspaceProvider } from '../src/editor/layout/Workspace'

test('focus leaves the saved panel choice and input shortcuts alone', () => {
  const width = jest.fn()
  render(
    <TooltipProvider>
      <WorkspaceProvider>
        <FocusButton />
        <ResizableSideRail side="right" surface="properties" title="Properties" defaultWidthPx={288} defaultCollapsed onWidthChange={width}>
          <div contentEditable role="textbox" />
        </ResizableSideRail>
      </WorkspaceProvider>
    </TooltipProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Show Properties' }))
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'F9' })
  expect(width).toHaveBeenLastCalledWith(288)
  fireEvent.click(screen.getByRole('button', { name: 'Focus' }))
  expect(width).toHaveBeenLastCalledWith(0)
  fireEvent.keyDown(window, { key: ']' })
  fireEvent.keyDown(window, { key: 'F9' })
  expect(width).toHaveBeenLastCalledWith(288)
  expect(screen.getByRole('textbox')).toBeInTheDocument()
})
