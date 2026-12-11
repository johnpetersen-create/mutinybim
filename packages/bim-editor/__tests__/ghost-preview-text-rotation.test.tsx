/**
 * @jest-environment jsdom
 */
import { fireEvent, render } from '@testing-library/react'
import { asElementId, asRevision, builtinPartType, DEFAULT_SETTINGS, drawView, executeCommand, viewOnPaper, type Command, type ModelState, type Primitive, type ViewElement } from '@permitzip/bim-kernel'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { PlaceOnDrawingLayer } from '../src/editor/planned/PlaceOnDrawingLayer'

if (typeof globalThis.PointerEvent === 'undefined') {
  ;(globalThis as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = MouseEvent
}

beforeAll(() => {
  installFirstPartyAddOns()
})

function run(model: ModelState, cmd: Command): ModelState {
  const res = executeCommand(model, cmd, { actor: { id: 'test', name: 'Test', kind: 'human' } })
  if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.message}`)
  return res.model
}

it('preserves symbol text rotationDeg in the 90° placement ghost, matching the saved plan glyph', () => {
  const dimmer = builtinPartType('builtin:switch-dimmer@1')
  if (!dimmer) throw new Error('expected builtin:switch-dimmer@1')

  let model: ModelState = { modelId: 'm-ghost-rot', revision: asRevision(0), settings: DEFAULT_SETTINGS, connections: [], elements: {} }
  model = run(model, { type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 })
  model = run(model, {
    type: 'create_view',
    viewId: 'v-plan',
    name: 'Level 1 Plan',
    viewType: 'floor_plan',
    crop: { min: { x: -5000, y: -5000 }, max: { x: 5000, y: 5000 } },
    props: { level: 'Level 1', scale: 48 },
  })

  const viewEl = model.elements['v-plan'] as ViewElement
  const view = viewOnPaper(model, viewEl, { center: { x: 100, y: 100 }, size: { x: 200, y: 200 }, scale: 48, modelCenter: { x: 0, y: 0 } })

  const { container } = render(
    <svg width={200} height={200}>
      <PlaceOnDrawingLayer
        model={model}
        view={view}
        spec={{ kind: 'new', typeId: dimmer.id, definition: dimmer.definition, inModel: false, heightMm: 1200, rotationDeg: 90 }}
        paperOf={() => ({ x: 100, y: 100 })}
        submit={() => null}
        hint={() => {}}
        onPlaced={() => {}}
        onCancel={() => {}}
      />
    </svg>,
  )

  const hit = container.querySelector('[data-testid="place-on-drawing-hit"]')!
  fireEvent.pointerMove(hit, { clientX: 100, clientY: 100, shiftKey: true })

  const ghostTexts = Array.from(container.querySelectorAll('[data-testid="place-on-drawing-ghost"] text'))
  expect(ghostTexts.map((el) => el.textContent)).toEqual(['S', 'D'])
  for (const el of ghostTexts) {
    expect(el.getAttribute('transform')).toMatch(/^rotate\(-90\.00 /)
  }

  // Compare against the committed plan view glyph for the same 90° dimmer.
  const placedModel = run(model, {
    type: 'place_part',
    partId: 'sw1',
    typeId: dimmer.id,
    partType: dimmer.definition,
    levelId: asElementId('L1'),
    position: { x: 0, y: 0 },
    offsetMm: 1200,
    rotationDeg: 90,
    mark: '',
  })
  const rendered: Primitive[] = []
  drawView(rendered, [], placedModel, viewEl, view.frame)
  const planTexts = rendered.filter((p) => p.kind === 'text' && (p.text === 'S' || p.text === 'D'))
  expect(planTexts.map((p) => (p.kind === 'text' ? p.text : ''))).toEqual(['S', 'D'])
  for (const p of planTexts) {
    if (p.kind === 'text') expect(p.rotate).toBe(-90)
  }
})
