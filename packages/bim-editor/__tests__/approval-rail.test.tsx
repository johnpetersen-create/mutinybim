import { fireEvent, render, screen } from '@testing-library/react'
import { TooltipProvider } from '@permitzip/bim-ui'
import { ResizableSideRail } from '../src/editor/layout/ResizableSideRail'
import { WorkspaceProvider } from '../src/editor/layout/Workspace'

test('returning to a decision opens a newly mounted phone drawer without expanding ordinary properties', () => {
  const container = document.createElement('div')
  container.setAttribute('data-rail-container', '')
  Object.defineProperty(container, 'clientWidth', { value: 390 })
  document.body.appendChild(container)
  const observer = globalThis.ResizeObserver
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  try {
    const rail = (review: boolean) => (
      <WorkspaceProvider>
        <TooltipProvider>
          <ResizableSideRail
            key={review ? 'approval' : 'inspector'}
            side="right" surface="properties" defaultWidthPx={288}
            title={review ? 'Review changes' : 'Properties'}
            expandNonce={2} initiallyExpanded={review} keepMounted
          >
            <button type="button">Review decision</button>
          </ResizableSideRail>
        </TooltipProvider>
      </WorkspaceProvider>
    )
    const { rerender } = render(rail(false), { container })
    const decision = () => screen.queryByRole('button', { name: 'Review decision' })
    expect(decision()).toBeNull()
    rerender(rail(true))
    expect(decision()).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Review changes' }))
    expect(decision()).toBeNull()
    rerender(rail(false))
    expect(decision()).toBeNull()
  } finally {
    globalThis.ResizeObserver = observer
  }
})
