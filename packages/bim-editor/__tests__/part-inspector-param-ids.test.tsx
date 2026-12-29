import { render, screen } from '@testing-library/react'
import { asElementId, displayProfileOf, type PartInstance, type PartTypeDefinition } from '@permitzip/bim-kernel'
import { PartInspector } from '../src/editor/inspector/PartInspector'
import { TooltipProvider } from '../src/ui/tooltip'

const partType: PartTypeDefinition = {
  category: 'generic',
  familyName: 'Cabinet',
  typeName: 'Open shelf',
  geometry: [{ kind: 'box', center: [0, 0, 450], size: [350, 1200, 900] }],
  symbol: [],
  tagFields: [],
  source: { kind: 'script' },
  connectors: [],
  typeParams: [],
  typeValues: {},
  instanceParams: [
    { name: 'width', label: 'Width', kind: 'length', default: 1200, min: 1 },
    { name: 'height', label: 'Height', kind: 'length', default: 900, min: 1 },
    { name: 'opening_height', label: 'Clear shelf opening', kind: 'length', formula: '(height - 4 * 18) / 3' },
  ],
}

const part: PartInstance = {
  id: asElementId('part-1'),
  kind: 'part',
  version: 0,
  authoredRev: {},
  typeId: asElementId('builtin:test-cabinet@1'),
  levelId: asElementId('l1'),
  position: { x: 0, y: 0 },
  offsetMm: 0,
  rotationDeg: 0,
  mark: 'CAB-1',
  values: { width: 1200, height: 900 },
}

describe('PartInspector parameter input IDs', () => {
  it('keeps instance parameters named height distinct from the built-in height-above-level input', () => {
    render(
      <TooltipProvider>
        <PartInspector
          profile={displayProfileOf('metric')}
          part={part}
          type={partType}
          typeId={part.typeId}
          levelName="Level 1"
          canEdit
          saving="saved"
          saveMessage={null}
          formatValue={(_, v) => String(v)}
          partsOfType={() => 1}
          onInstance={() => null}
          onType={() => null}
          onRotate={() => null}
          onDelete={() => {}}
        />
      </TooltipProvider>,
    )

    const elevationInput = screen.getByLabelText(/^Height above level/)
    const paramHeightInput = screen.getByLabelText(/^Height \(/)

    expect(elevationInput).not.toBe(paramHeightInput)
    expect(elevationInput.id).toBe('bm-part-height')
    expect(paramHeightInput.id).toBe('bm-part-param-height')
    const opening = screen.getByLabelText(/^Clear shelf opening/) as HTMLInputElement
    expect(opening.disabled).toBe(true)
    expect(opening.value).toBe('276')
  })
})
