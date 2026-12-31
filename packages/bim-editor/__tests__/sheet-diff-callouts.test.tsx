import { fireEvent, render, screen } from '@testing-library/react'
import { asRevision, DEFAULT_SETTINGS, type ModelState, type SheetImpactHighlight, type SheetScene } from '@permitzip/bim-kernel'
import { SheetDiffGraphic, SheetDiffViewer } from '../src/editor/branches/SheetDiffViewer'

const model: ModelState = { modelId: 'comparison', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }

function change(viewportId: string, x: number, y: number): SheetImpactHighlight {
  return {
    elementId: 'wall', viewportId, status: 'modified', label: 'Wall 101',
    min: { x, y }, max: { x: x + 25, y: y + 20 },
  }
}

function compare(highlights: SheetImpactHighlight[]) {
  const sheet = {
    sheetId: 'sheet', number: 'A-101', name: 'Plan and section', discipline: 'architecture',
    changedElementIds: ['wall'], reasons: [], highlights,
  }
  render(<SheetDiffViewer sheet={sheet} beforeModel={model} afterModel={model} baseLabel="Base" targetLabel="Target" />)
  return screen.getByLabelText('Sheet change callouts')
}

function bounds(rect: SVGRectElement) {
  const top = Number(rect.getAttribute('y'))
  return { top, bottom: top + Number(rect.getAttribute('height')) }
}

test('a plan label clears the change in a later section and the two labels stay separate (#1506)', () => {
  const overlay = compare([change('plan', 50, 100), change('section', 110, 84)])
  const labels = overlay.querySelectorAll<SVGRectElement>('g > rect:last-of-type')
  expect(screen.getAllByText('~ Wall 101')).toHaveLength(2)
  const plan = bounds(labels[0]!)
  const section = bounds(labels[1]!)
  expect(plan.bottom < 84 || plan.top > 104).toBe(true)
  expect(section.bottom < plan.top || section.top > plan.bottom).toBe(true)
})

test('a change at the top of the paper keeps its label below its outline', () => {
  const overlay = compare([change('plan', 50, 6)])
  expect(bounds(overlay.querySelector<SVGRectElement>('g > rect:last-of-type')!).top).toBeGreaterThan(26)
})

test('a hidden change does not displace an unobstructed label in Before mode', () => {
  const overlay = compare([change('plan', 50, 100), { ...change('section', 110, 84), status: 'added' }])
  fireEvent.click(screen.getByTestId('sheet-diff-mode-before'))
  expect(overlay.querySelectorAll('text')).toHaveLength(1)
  expect(bounds(overlay.querySelector<SVGRectElement>('g > rect:last-of-type')!).bottom).toBe(97)
})

test('dense drawings defer label placement until requested and keep every callout available', () => {
  const highlights = Array.from({ length: 150 }, (_, i) => change(String(i), i, i))
  const sheet = {
    sheetId: 'sheet', number: 'A-101', name: 'Plan', discipline: 'architecture',
    changedElementIds: ['wall'], reasons: [], highlights,
  }
  render(<SheetDiffViewer sheet={sheet} beforeModel={model} afterModel={model} baseLabel="Base" targetLabel="Target" />)
  const toggle = screen.getByTestId('sheet-diff-callouts')
  expect(toggle.textContent).toContain('Callouts (150)')
  expect(screen.queryByLabelText('Sheet change callouts')).toBeNull()
  fireEvent.click(toggle)
  expect(screen.getByLabelText('Sheet change callouts').querySelectorAll('text')).toHaveLength(150)
  fireEvent.click(toggle)
  expect(screen.queryByLabelText('Sheet change callouts')).toBeNull()
})

test('large vector sheets use one image, release it when replaced and keep linked schedules interactive', () => {
  const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
  const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
  let sequence = 0
  const create = jest.fn((_blob: Blob) => 'blob:drawing-' + ++sequence)
  const revoke = jest.fn()
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revoke })
  const scene: SheetScene = {
    paper: { x: 900, y: 600 }, revision: 1, tags: [], dimensions: [], details: [], schedule: [],
    primitives: Array.from({ length: 3000 }, (_, i) => ({
      kind: 'line', a: { x: i / 4, y: 0 }, b: { x: i / 4, y: 500 }, pen: 'medium',
    })),
  }
  try {
    const { container, rerender, unmount } = render(<SheetDiffGraphic scene={scene} label="S-001" />)
    const first = screen.getByRole('img', { name: 'S-001' })
    expect(first.getAttribute('src')).toBe('blob:drawing-1')
    expect(create.mock.calls[0]?.[0].type).toBe('image/svg+xml')
    expect(container.querySelectorAll('line')).toHaveLength(0)
    rerender(<SheetDiffGraphic scene={scene} label="S-001 updated" />)
    expect(create).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('img')).toBe(first)
    const next = { ...scene, primitives: scene.primitives.slice(1) }
    rerender(<SheetDiffGraphic scene={next} label="S-002" />)
    const second = screen.getByRole('img', { name: 'S-002' })
    expect(second).not.toBe(first)
    expect(first.isConnected).toBe(false)
    expect(second.getAttribute('src')).toBe('blob:drawing-2')
    expect(revoke).toHaveBeenCalledWith('blob:drawing-1')
    const linked: SheetScene = { ...scene, primitives: [...scene.primitives, {
      kind: 'text', at: { x: 10, y: 10 }, size: 4, anchor: 'start', text: 'Cut sheet', href: 'https://example.org/spec',
    }] }
    rerender(<SheetDiffGraphic scene={linked} label="P-601" />)
    expect(revoke).toHaveBeenCalledWith('blob:drawing-2')
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.org/spec')
    rerender(<SheetDiffGraphic scene={scene} label="S-001" />)
    fireEvent.error(screen.getByRole('img'))
    expect(container.querySelectorAll('line')).toHaveLength(3000)
    unmount()
    expect(revoke).toHaveBeenCalledTimes(3)
  } finally {
    if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate)
    else Reflect.deleteProperty(URL, 'createObjectURL')
    if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke)
    else Reflect.deleteProperty(URL, 'revokeObjectURL')
  }
})
