/**
 * @jest-environment jsdom
 *
 * Wave 7 (#1063): Verifies `<TitleBlocksSection />` live kernel SVG previews
 * (`TitleBlockSvgPreview`) and orientation/graphic badges for right-edge and
 * bottom-edge graphic title blocks, plus interactive `<TitleBlockGraphicDialog />`
 * authoring flows (Inspect, New graphic title block, right <-> bottom orientation
 * switching, monochrome plot preview toggle, and adding/editing graphic slot
 * field bindings).
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { asElementId, type Sheet, type TitleBlockDefinition } from '@permitzip/bim-kernel'
import { SheetDialog } from '../src/editor/views-sheets/ViewsSheetsDialogs'
import { TooltipProvider } from '@permitzip/bim-ui'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TitleBlocksSection } from '../src/editor/views-sheets/TitleBlocksSection'
import { createStarterGraphicTitleBlock, TitleBlockSvgPreview } from '../src/editor/views-sheets/TitleBlockGraphicDialog'
import type { TitleBlockList } from '../src/editor/views-sheets/title-blocks-client'

beforeAll(() => {
  if (typeof globalThis.PointerEvent === 'undefined') {
    ;(globalThis as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = MouseEvent
  }
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.setPointerCapture ??= () => undefined
  Element.prototype.releasePointerCapture ??= () => undefined
  Element.prototype.scrollIntoView ??= () => undefined
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
})

function buildSampleList(): TitleBlockList {
  const rightDef = createStarterGraphicTitleBlock('right')
  const bottomDef = createStarterGraphicTitleBlock('bottom')
  return {
    defaultId: 'tb-right-graphic',
    canWrite: true,
    choices: [
      {
        id: 'tb-right-graphic',
        name: 'Studio Right Graphic',
        paperName: rightDef.paperName,
        isDefault: true,
        row: {
          id: 'tb-right-graphic',
          revision: 1,
          name: 'Studio Right Graphic',
          definition: rightDef,
        },
      },
      {
        id: 'tb-bottom-graphic',
        name: 'Studio Bottom Bar',
        paperName: bottomDef.paperName,
        isDefault: false,
        row: {
          id: 'tb-bottom-graphic',
          revision: 1,
          name: 'Studio Bottom Bar',
          definition: bottomDef,
        },
      },
    ],
  }
}

function renderTitleBlocksSection(
  list: TitleBlockList,
  overrides: {
    readonly makeDefault?: (id: string) => Promise<void>
    readonly publish?: (input: { readonly name: string; readonly definition: TitleBlockDefinition }) => Promise<void>
  } = {},
) {
  const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
  return render(
    <EditorHostProvider host={host}>
      <TooltipProvider>
        <TitleBlocksSection
          load={async () => list}
          makeDefault={overrides.makeDefault ?? (async () => undefined)}
          publish={overrides.publish}
        />
      </TooltipProvider>
    </EditorHostProvider>,
  )
}

describe('wave7-title-block-section-1063', () => {
  it('stages graphics in sheet properties and preserves the selected paper until Save', async () => {
    const host = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })
    const save = jest.fn(() => null)
    const sheet: Sheet = {
      kind: 'sheet', id: asElementId('a-201'), number: 'A-201', title: 'Plans', version: 1, authoredRev: {}, viewIds: [],
      props: { titleBlock: 'iso_a1_mutinybim' },
    }
    render(
      <EditorHostProvider host={host}>
        <SheetDialog sheet={sheet} suggestedNumber="A-202" onCancel={jest.fn()} onSave={save} />
      </EditorHostProvider>,
    )
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Floor plans' } })
    fireEvent.click(screen.getByRole('button', { name: 'New graphic title block' }))
    expect(screen.getByRole('img', { name: 'ISO A1 title block preview' })).toHaveAttribute('viewBox', '0 0 841 594')
    expect(screen.queryByRole('button', { name: 'Publish to library' })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: /layout & ink/i }))
    fireEvent.change(screen.getByLabelText('Title block name'), { target: { value: 'Plan border' } })
    fireEvent.click(screen.getByRole('radio', { name: /bottom edge/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Use on this sheet' }))
    expect(screen.getByLabelText('Title block')).toHaveTextContent('Plan border')
    fireEvent.click(screen.getByRole('button', { name: 'Edit title block graphics' }))
    expect(screen.getByText('Strip (bottom)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: /layout & ink/i }))
    fireEvent.change(screen.getByLabelText('Title block name'), { target: { value: 'Discard me' } })
    fireEvent.click(screen.getByText('Close', { selector: 'button' }))
    expect(save).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      number: 'A-201', name: 'Floor plans', titleBlock: 'iso_a1_mutinybim',
      titleBlockRow: expect.objectContaining({
        id: expect.stringMatching(/^sheet-title-block-/), revision: 1, name: 'Plan border',
        definition: expect.objectContaining({ orientation: 'bottom', paperMm: { x: 841, y: 594 } }),
      }),
    })))
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('renders live SVG previews and orientation/graphic badges for right-edge and bottom-edge graphic title blocks', async () => {
    renderTitleBlocksSection(buildSampleList())

    const rightTitle = await screen.findByText('Studio Right Graphic')
    const bottomTitle = screen.getByText('Studio Bottom Bar')

    const rightRow = rightTitle.closest('tr')
    const bottomRow = bottomTitle.closest('tr')
    expect(rightRow).not.toBeNull()
    expect(bottomRow).not.toBeNull()
    if (!rightRow || !bottomRow) return

    // Right-edge graphic row: live SVG preview + Right strip / slot / graphic badges
    const rightSvg = within(rightRow).getByRole('img', { name: /ARCH D title block preview/i })
    expect(rightSvg.tagName.toLowerCase()).toBe('svg')
    expect(rightSvg.getAttribute('viewBox')).toMatch(/^0 0 \d+(\.\d+)? \d+(\.\d+)?$/)
    expect(rightSvg.querySelectorAll('rect').length).toBeGreaterThan(1)
    expect(rightSvg.querySelectorAll('line').length).toBeGreaterThan(0)
    expect(rightSvg.querySelectorAll('text').length).toBeGreaterThan(0)
    expect(within(rightRow).getByText('Right strip')).toBeInTheDocument()
    expect(within(rightRow).getByText('4 slots')).toBeInTheDocument()
    expect(within(rightRow).getByText('2 graphic')).toBeInTheDocument()
    expect(within(rightRow).getByText('Default')).toBeInTheDocument()

    // Bottom-edge graphic row: live SVG preview with polygon accent + Bottom strip / slot / graphic badges
    const bottomSvg = within(bottomRow).getByRole('img', { name: /ARCH D title block preview/i })
    expect(bottomSvg.tagName.toLowerCase()).toBe('svg')
    expect(bottomSvg.getAttribute('viewBox')).toMatch(/^0 0 \d+(\.\d+)? \d+(\.\d+)?$/)
    expect(bottomSvg.querySelectorAll('polygon').length).toBeGreaterThan(0)
    expect(bottomSvg.querySelectorAll('line').length).toBeGreaterThan(0)
    expect(bottomSvg.querySelectorAll('text').length).toBeGreaterThan(0)
    expect(within(bottomRow).getByText('Bottom strip')).toBeInTheDocument()
    expect(within(bottomRow).getByText('3 slots')).toBeInTheDocument()
    expect(within(bottomRow).getByText('3 graphic')).toBeInTheDocument()
  })

  it('opens TitleBlockGraphicDialog via Inspect, switches orientation (right <-> bottom), and toggles monochrome plot mode', async () => {
    renderTitleBlocksSection(buildSampleList())

    const rightRow = (await screen.findByText('Studio Right Graphic')).closest('tr')
    expect(rightRow).not.toBeNull()
    if (!rightRow) return

    fireEvent.click(within(rightRow).getByRole('button', { name: /^inspect$/i }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Graphic title block inspector')).toBeInTheDocument()
    expect(within(dialog).getByText('Strip (right)')).toBeInTheDocument()
    expect(within(dialog).queryByRole('alert')).toBeNull()

    const previewSvg = () => within(dialog).getByRole('img', { name: /ARCH D title block preview/i })
    expect(previewSvg().innerHTML).toContain('#9DB01C')

    // Toggle monochrome plot mode on and confirm accent ink is flattened to monochrome
    const monoToggle = within(dialog).getByRole('radio', { name: /monochrome plot/i })
    const colorToggle = within(dialog).getByRole('radio', { name: /^color$/i })
    fireEvent.click(monoToggle)
    expect(monoToggle).toHaveAttribute('aria-checked', 'true')
    expect(previewSvg().innerHTML).not.toContain('#9DB01C')
    expect(previewSvg().innerHTML).not.toContain('#F4F7E1')

    // Toggle back to color mode
    fireEvent.click(colorToggle)
    expect(colorToggle).toHaveAttribute('aria-checked', 'true')
    expect(previewSvg().innerHTML).toContain('#9DB01C')

    // Switch to Layout & ink and flip orientation right -> bottom -> right
    fireEvent.click(within(dialog).getByRole('radio', { name: /layout & ink/i }))
    const bottomEdgeRadio = within(dialog).getByRole('radio', { name: /bottom edge \(horizontal\)/i })
    const rightEdgeRadio = within(dialog).getByRole('radio', { name: /right edge \(vertical\)/i })

    const rightSvgSnapshot = previewSvg().innerHTML
    fireEvent.click(bottomEdgeRadio)
    expect(bottomEdgeRadio).toHaveAttribute('aria-checked', 'true')
    expect(within(dialog).getByText('Strip (bottom)')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Strip height (mm)')).toBeInTheDocument()
    expect(within(dialog).queryByRole('alert')).toBeNull()
    expect(previewSvg().innerHTML).not.toBe(rightSvgSnapshot)

    fireEvent.click(rightEdgeRadio)
    expect(rightEdgeRadio).toHaveAttribute('aria-checked', 'true')
    expect(within(dialog).getByText('Strip (right)')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Strip width (mm)')).toBeInTheDocument()
    expect(within(dialog).queryByRole('alert')).toBeNull()
  })

  it('opens via New graphic title block, adds and edits a graphic slot field binding, updates the live SVG preview, and publishes cleanly', async () => {
    const publish = jest.fn<Promise<void>, [{ readonly name: string; readonly definition: TitleBlockDefinition }]>(
      async () => undefined,
    )
    renderTitleBlocksSection(buildSampleList(), { publish })

    await screen.findByText('Studio Right Graphic')
    fireEvent.click(screen.getByRole('button', { name: /new graphic title block/i }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Strip (bottom)')).toBeInTheDocument()
    expect(within(dialog).getByText('Editing slot 1: graphic')).toBeInTheDocument()
    expect(within(dialog).getByText('Bound texts & fields (3)')).toBeInTheDocument()

    const previewSvg = () => within(dialog).getByRole('img', { name: /ARCH D title block preview/i })
    const initialTextCount = previewSvg().querySelectorAll('text').length

    // Add a new field-bound text item to the graphic slot (defaults to sheet_number)
    fireEvent.click(within(dialog).getByRole('button', { name: /text \/ field/i }))
    expect(within(dialog).getByText('Bound texts & fields (4)')).toBeInTheDocument()
    expect(previewSvg().querySelectorAll('text').length).toBe(initialTextCount + 1)

    // Rebind the new text item from sheet_number to project_number and confirm live SVG reflects sample 2026-001
    const fieldSelect = within(dialog).getByLabelText('Text 4 bound field') as HTMLSelectElement
    expect(fieldSelect.value).toBe('sheet_number')
    fireEvent.change(fieldSelect, { target: { value: 'project_number' } })
    expect(fieldSelect.value).toBe('project_number')
    expect(previewSvg().textContent).toContain('2026-001')

    // Switch to custom {field} template text and confirm live interpolation in SVG preview
    fireEvent.change(fieldSelect, { target: { value: '' } })
    const contentInput = within(dialog).getByLabelText('Text 4 content') as HTMLInputElement
    fireEvent.change(contentInput, { target: { value: 'REV {latest_revision} — {sheet_number}' } })
    expect(previewSvg().textContent).toContain('REV 1 — G-101')
    expect(within(dialog).queryByRole('alert')).toBeNull()

    // Publish the authored graphic title block
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: /publish to library/i }))
    })
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1))
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Custom Graphic Title Block',
        definition: expect.objectContaining({
          orientation: 'bottom',
          paperName: 'ARCH D',
        }),
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})

it('previews default guides and hides custom guides with the drawing area', () => {
  const definition = createStarterGraphicTitleBlock('bottom')
  const view = render(<TitleBlockSvgPreview definition={definition} />)
  const lines = () => screen.getByTestId('alignment-guides').querySelectorAll('line')
  // Four cells with two clear edges each, five boundaries and four centers, plus five horizontal guides.
  expect(lines()).toHaveLength(22)
  const custom = { ...definition, alignmentGuides: { columns: 2, rows: 1, centerlines: false } }
  view.rerender(<TitleBlockSvgPreview definition={custom} />)
  expect(lines()).toHaveLength(5)
  view.rerender(<TitleBlockSvgPreview definition={custom} showDrawingArea={false} />)
  expect(screen.queryByTestId('alignment-guides')).toBeNull()
  view.rerender(<TitleBlockSvgPreview definition={custom} compact />)
  expect(screen.queryByTestId('alignment-guides')).toBeNull()
})
