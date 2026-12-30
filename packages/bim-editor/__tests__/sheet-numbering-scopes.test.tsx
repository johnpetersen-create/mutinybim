/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision, type Sheet } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import { ViewsSheetsPanel } from '../src/editor/views-sheets/ViewsSheetsPanel'
import { SheetDialog } from '../src/editor/views-sheets/ViewsSheetsDialogs'
import { documentTabText } from '../src/editor/views-sheets/document-tabs'

function runOk(model: ModelState, command: Command): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, command))
  if (!res.ok) throw new Error(`${command.type}: ${res.error.message}`)
  return res.model
}

describe('editor sheet numbering scope UI (#4238)', () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  })

  it('shows numberingScope badges on scoped sheets while keeping unscoped sheets clean', () => {
    let m: ModelState = { modelId: 'ui-scopes', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
    m = runOk(m, { type: 'create_sheet', sheetId: 'legacy-1', number: 'A-101', name: 'Legacy Floor Plan', discipline: 'architecture' })
    m = runOk(m, { type: 'create_sheet', sheetId: 'east-x1', number: 'X1', name: 'Sample East Overview', group: 'Sample East', numberingScope: 'Sample East', discipline: 'general' })
    m = runOk(m, { type: 'create_sheet', sheetId: 'west-x1', number: 'X1', name: 'Sample West Overview', group: 'Sample West', numberingScope: 'Sample West', discipline: 'general' })

    const onOpen = jest.fn()
    render(
      <TooltipProvider>
        <ViewsSheetsPanel
          model={m}
          canEdit
          blockedReason=""
          open={{ kind: 'model', mode: 'plan' }}
          onOpen={onOpen}
          onRequest={jest.fn()}
        />
      </TooltipProvider>,
    )

    expect(screen.getByTestId('sheet-scope-east-x1')).toHaveTextContent('Sample East')
    expect(screen.getByTestId('sheet-scope-west-x1')).toHaveTextContent('Sample West')
    expect(screen.queryByTestId('sheet-scope-legacy-1')).toBeNull()

    // Document tab titles include numbering scope for scoped sheets only.
    const index = {
      views: [],
      sheets: [m.elements['legacy-1'] as Sheet, m.elements['east-x1'] as Sheet, m.elements['west-x1'] as Sheet],
    }
    expect(documentTabText({ kind: 'sheet', id: 'legacy-1' }, index).title).toBe('A-101 Legacy Floor Plan')
    expect(documentTabText({ kind: 'sheet', id: 'east-x1' }, index).title).toBe('X1 [Sample East] Sample East Overview')
    expect(documentTabText({ kind: 'sheet', id: 'west-x1' }, index).title).toBe('X1 [Sample West] Sample West Overview')
  })

  it('edits and clears numberingScope in SheetDialog', async () => {
    const saved: Array<Record<string, unknown>> = []
    const onSave = jest.fn((input: Record<string, unknown>) => {
      saved.push(input)
      return null
    })
    const onCancel = jest.fn()
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    render(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <SheetDialog
            sheet={null}
            suggestedNumber="X1"
            onCancel={onCancel}
            onSave={onSave}
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )

    const scopeInput = screen.getByTestId('sheet-numbering-scope')
    fireEvent.change(scopeInput, { target: { value: 'Sample East' } })
    fireEvent.submit(scopeInput.closest('form')!)

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(saved[0]).toMatchObject({
      number: 'X1',
      numberingScope: 'Sample East',
    })
  })
})
