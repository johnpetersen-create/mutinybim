/**
 * @jest-environment jsdom
 *
 * #2288 Editor control for greyed (halftone) earlier-step elements in
 * ViewPropertiesPanel — tested in both Light and Dark themes, including
 * inspecting existing greyed elements, adding from selection, adding by
 * mark/ID, restoring individual elements, clearing all, and read-only gating.
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { asElementId, type BimElement, type Command, type ModelState, type ViewElement } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../../host'
import { createLocalEditorHost } from '../../host/local'
import { TooltipProvider } from '../../ui/tooltip'
import { ViewPropertiesPanel, resolveHalftoneElementInput } from '../views-sheets/ViewPropertiesPanel'

const el = (raw: Record<string, unknown>): BimElement => ({ version: 1, authoredRev: {}, ...raw }) as unknown as BimElement

function fixtureElements(view: ViewElement): ModelState['elements'] {
  return {
    [view.id]: view,
    't.rtu': el({ id: 't.rtu', kind: 'part_type', definition: { familyName: 'Rooftop unit', typeName: '6 ton' } }),
    'rtu-1': el({ id: 'rtu-1', kind: 'part', typeId: 't.rtu', mark: 'RTU-1' }),
    'disc-rtu-1': el({ id: 'disc-rtu-1', kind: 'part', typeId: 't.rtu', mark: 'SD-RTU-1' }),
    'sa-main-s1': el({ id: 'sa-main-s1', kind: 'run_segment', domain: 'duct', systemId: 'sys', start: { x: 0, y: 0, z: 0 }, end: { x: 1000, y: 0, z: 0 }, links: {}, branches: [], size: { shape: 'rect', width: 500, height: 250 } }),
  }
}

function makeView(halftoneElementIds?: readonly string[]): ViewElement {
  return {
    id: asElementId('view-m730-install-step-2'),
    kind: 'view',
    name: 'M-730 step 2: Connect supply and return',
    viewType: 'three_d',
    version: 1,
    authoredRev: {},
    cropMin: { x: 0, y: 0 },
    cropMax: { x: 10000, y: 10000 },
    props: {
      discipline: 'mechanical',
      detailLevel: 'fine',
      scale: 48,
      ...(halftoneElementIds ? { halftoneElementIds } : {}),
    },
  }
}

describe('ViewPropertiesPanel greyed elements control (#2288)', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it.each(['light', 'dark'] as const)('inspects, adds from selection, adds by mark, restores one, and clears all in %s theme', (theme) => {
    document.documentElement.className = theme
    const view = makeView(['rtu-1'])
    const elements = fixtureElements(view)
    const submitted: { cmd: Command; label: string | undefined }[] = []
    const submit = jest.fn((cmd: Command, label?: string) => {
      submitted.push({ cmd, label })
      return null
    })
    const onSelectElement = jest.fn()
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })

    render(
      <div className={theme} data-theme={theme}>
        <EditorHostProvider host={host}>
          <TooltipProvider>
            <ViewPropertiesPanel
              view={view}
              canEdit
              blockedReason=""
              submit={submit}
              references={[]}
              display="drawing"
              onDisplay={jest.fn()}
              onRename={jest.fn()}
              elements={elements}
              selectedElementIds={['disc-rtu-1']}
              onSelectElement={onSelectElement}
            />
          </TooltipProvider>
        </EditorHostProvider>
      </div>,
    )

    // Existing greyed element is shown by mark and clickable to focus.
    const existingRow = screen.getByTestId('view-halftone-item-rtu-1')
    expect(existingRow).toHaveTextContent('RTU-1')
    fireEvent.click(screen.getByRole('button', { name: 'RTU-1' }))
    expect(onSelectElement).toHaveBeenCalledWith('rtu-1')

    // Add from current selection ("Grey selected (1)").
    const addSelected = screen.getByTestId('view-halftone-add-selected')
    expect(addSelected).toHaveTextContent('Grey selected (1)')
    fireEvent.click(addSelected)
    act(() => {
      jest.runAllTimers()
    })
    expect(submitted[0]?.cmd).toEqual({
      type: 'set_view_properties',
      viewId: view.id,
      props: { halftoneElementIds: ['rtu-1', 'disc-rtu-1'] },
    })

    // Add by ID via input form.
    const input = screen.getByTestId('view-halftone-add-input')
    fireEvent.change(input, { target: { value: 'sa-main-s1' } })
    fireEvent.click(screen.getByTestId('view-halftone-add-submit'))
    act(() => {
      jest.runAllTimers()
    })
    expect(submitted[1]?.cmd).toEqual({
      type: 'set_view_properties',
      viewId: view.id,
      props: { halftoneElementIds: ['rtu-1', 'disc-rtu-1', 'sa-main-s1'] },
    })

    // Restoring a single item sends the filtered list.
    fireEvent.click(screen.getByTestId('view-halftone-remove-rtu-1'))
    act(() => {
      jest.runAllTimers()
    })
    expect(submitted[2]?.cmd).toEqual({
      type: 'set_view_properties',
      viewId: view.id,
      props: { halftoneElementIds: ['disc-rtu-1', 'sa-main-s1'] },
    })

    // Clearing all sends an empty list.
    fireEvent.click(screen.getByTestId('view-halftone-clear-all'))
    act(() => {
      jest.runAllTimers()
    })
    expect(submitted[3]?.cmd).toEqual({
      type: 'set_view_properties',
      viewId: view.id,
      props: { halftoneElementIds: [] },
    })
  })

  it('disables all greyed-element mutations when read-only and shows blockedReason', () => {
    const view = makeView(['rtu-1'])
    const elements = fixtureElements(view)
    const submit = jest.fn(() => null)
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })

    render(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <ViewPropertiesPanel
            view={view}
            canEdit={false}
            blockedReason="Read-only preview; sign in to edit."
            submit={submit}
            references={[]}
            display="drawing"
            onDisplay={jest.fn()}
            onRename={jest.fn()}
            elements={elements}
            selectedElementIds={['disc-rtu-1']}
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )

    expect(screen.getByTestId('view-halftone-clear-all')).toBeDisabled()
    expect(screen.getByTestId('view-halftone-add-selected')).toBeDisabled()
    expect(screen.getByTestId('view-halftone-add-input')).toBeDisabled()
    expect(screen.getByTestId('view-halftone-add-submit')).toBeDisabled()
    expect(screen.getByTestId('view-halftone-remove-rtu-1')).toBeDisabled()
    expect(screen.getByTestId('view-halftone-readonly')).toHaveTextContent('Read-only preview; sign in to edit.')
    expect(submit).not.toHaveBeenCalled()
  })

  it('resolves marks and IDs cleanly and refuses duplicates or unknown queries', () => {
    const view = makeView(['rtu-1'])
    const elements = fixtureElements(view)
    expect(resolveHalftoneElementInput(elements, 'sd-rtu-1', ['rtu-1'])).toEqual({ ok: true, elementId: 'disc-rtu-1', label: 'SD-RTU-1' })
    expect(resolveHalftoneElementInput(elements, 'rtu-1', ['rtu-1'])).toEqual({ ok: false, reason: 'RTU-1 is already greyed in this view.' })
    expect(resolveHalftoneElementInput(elements, 'missing-99', ['rtu-1'])).toEqual({ ok: false, reason: 'No live model element matches "missing-99".' })
  })
})
