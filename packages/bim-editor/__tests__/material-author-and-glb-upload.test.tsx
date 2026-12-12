/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { materialRowProblems, visualAssetRowProblems } from '@permitzip/bim-kernel'
import {
  MaterialAuthorDialog,
  type AuthoredMaterialSubmission,
} from '../src/editor/architecture/MaterialAuthorDialog'
import {
  GlbUploadSection,
  MAX_GLB_UPLOAD_BYTES,
  isValidGlbMagic,
  type GlbAssetSubmission,
} from '../src/editor/architecture/GlbUploadSection'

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

function chooseOption(testId: string, option: RegExp) {
  fireEvent.keyDown(screen.getByTestId(testId), { key: 'Enter' })
  fireEvent.keyDown(screen.getByRole('option', { name: option }), { key: 'Enter' })
}

function sliderThumb(testId: string): HTMLElement {
  return within(screen.getByTestId(testId)).getByRole('slider')
}

describe('MaterialAuthorDialog', () => {
  it('opens from the built-in trigger, authors a PBR material, and emits a valid MaterialDef with custom.<slug> id', () => {
    const onSaveMaterial = jest.fn<void, [AuthoredMaterialSubmission]>()
    render(<MaterialAuthorDialog onSaveMaterial={onSaveMaterial} />)

    expect(screen.queryByTestId('material-author-dialog')).toBeNull()

    fireEvent.click(screen.getByTestId('material-author-trigger'))
    const dialog = screen.getByTestId('material-author-dialog')
    expect(dialog).toBeInTheDocument()

    // Fill name, pattern, scope, color, tile dimensions, sliders, license, and tags.
    fireEvent.change(screen.getByTestId('material-author-name'), {
      target: { value: 'Brushed Brass' },
    })
    chooseOption('material-author-pattern', /^Metal$/i)
    chooseOption('material-author-scope', /Firm Library/i)
    fireEvent.change(screen.getByTestId('material-author-color'), {
      target: { value: '#c49a45' },
    })

    // Step roughness down from 0.80 -> 0.75 and metalness up from 0.00 -> 0.10.
    const roughnessThumb = sliderThumb('material-author-roughness-slider')
    fireEvent.keyDown(roughnessThumb, { key: 'ArrowLeft' })
    expect(screen.getByTestId('material-author-roughness-value')).toHaveTextContent('0.75')

    const metalnessThumb = sliderThumb('material-author-metalness-slider')
    fireEvent.keyDown(metalnessThumb, { key: 'ArrowRight' })
    fireEvent.keyDown(metalnessThumb, { key: 'ArrowRight' })
    expect(screen.getByTestId('material-author-metalness-value')).toHaveTextContent('0.10')

    // Set physical tile width & height in mm.
    fireEvent.change(screen.getByTestId('material-author-tile-width'), {
      target: { value: '600' },
    })
    fireEvent.change(screen.getByTestId('material-author-tile-height'), {
      target: { value: '1200' },
    })

    chooseOption('material-author-license', /Apache-2\.0/i)
    fireEvent.change(screen.getByTestId('material-author-tags'), {
      target: { value: 'Hardware, Trim, hardware' },
    })

    fireEvent.click(screen.getByTestId('material-author-submit'))

    expect(onSaveMaterial).toHaveBeenCalledTimes(1)
    const submission = onSaveMaterial.mock.calls[0]?.[0]
    expect(submission).toBeDefined()
    if (!submission) return

    expect(submission.scope).toBe('firm')
    expect(submission.license).toBe('Apache-2.0')
    expect(submission.tags).toEqual(['hardware', 'trim'])
    expect(materialRowProblems([submission.material])).toEqual([])
    expect(submission.material).toEqual({
      id: 'custom.brushed_brass',
      name: 'Brushed Brass',
      category: 'metal',
      color: '#c49a45',
      roughness: 0.75,
      metalness: 0.1,
      pattern: 'metal',
      textures: {
        tileWidthMm: 600,
        tileHeightMm: 1200,
      },
    })
  })

  it('shows validation alert for missing name or invalid hex color and uploads optional albedo texture map', async () => {
    const onSaveMaterial = jest.fn<void, [AuthoredMaterialSubmission]>()
    const onUploadTextureBlob = jest.fn<Promise<string>, [File, 'albedo' | 'normal' | 'roughness']>(
      async () => 'https://cdn.example.com/textures/terrazzo-albedo.png',
    )

    render(
      <MaterialAuthorDialog
        open
        onSaveMaterial={onSaveMaterial}
        onUploadTextureBlob={onUploadTextureBlob}
      />,
    )

    // Submitting with empty name shows validation alert without calling onSaveMaterial.
    fireEvent.click(screen.getByTestId('material-author-submit'))
    expect(screen.getByTestId('material-author-error')).toHaveTextContent(/material name/i)
    expect(onSaveMaterial).not.toHaveBeenCalled()

    // Invalid hex color also blocks submission.
    fireEvent.change(screen.getByTestId('material-author-name'), {
      target: { value: 'Venetian Terrazzo' },
    })
    fireEvent.change(screen.getByTestId('material-author-color'), {
      target: { value: 'not-a-hex' },
    })
    fireEvent.click(screen.getByTestId('material-author-submit'))
    expect(screen.getByTestId('material-author-error')).toHaveTextContent(/hex/i)
    expect(onSaveMaterial).not.toHaveBeenCalled()

    // Fix hex color and attach an albedo PNG texture.
    fireEvent.change(screen.getByTestId('material-author-color'), {
      target: { value: '#e2dcd0' },
    })
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const albedoFile = new File([pngBytes], 'terrazzo.png', { type: 'image/png' })
    fireEvent.change(screen.getByTestId('material-author-map-albedo'), {
      target: { files: [albedoFile] },
    })

    await waitFor(() => {
      expect(onUploadTextureBlob).toHaveBeenCalledWith(albedoFile, 'albedo')
      expect(screen.getByText('terrazzo.png')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('material-author-submit'))
    expect(onSaveMaterial).toHaveBeenCalledTimes(1)
    const submission = onSaveMaterial.mock.calls[0]?.[0]
    expect(submission?.material.id).toBe('custom.venetian_terrazzo')
    expect(submission?.material.textures).toEqual({
      tileWidthMm: 1000,
      tileHeightMm: 1000,
      albedo: 'https://cdn.example.com/textures/terrazzo-albedo.png',
    })
    expect(submission ? materialRowProblems([submission.material]) : ['missing']).toEqual([])
  })
})

describe('isValidGlbMagic', () => {
  it('accepts binary glTF magic headers and rejects plain text, PNG, JSON, and truncated buffers', () => {
    // Valid binary glTF 2.0 header ("glTF", version 2, length 12).
    const validGlb = new Uint8Array([
      0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00, 0x0c, 0x00, 0x00, 0x00,
    ])
    const minimalMagic = new Uint8Array([0x67, 0x6c, 0x54, 0x46])
    expect(isValidGlbMagic(validGlb)).toBe(true)
    expect(isValidGlbMagic(minimalMagic)).toBe(true)

    // Plain ASCII text.
    const plainText = new Uint8Array(Array.from('hello world', (ch) => ch.charCodeAt(0)))
    expect(isValidGlbMagic(plainText)).toBe(false)

    // PNG header.
    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(isValidGlbMagic(pngHeader)).toBe(false)

    // JSON .gltf text.
    const gltfJson = new Uint8Array(
      Array.from('{"asset":{"version":"2.0"}}', (ch) => ch.charCodeAt(0)),
    )
    expect(isValidGlbMagic(gltfJson)).toBe(false)

    // Empty and truncated headers.
    expect(isValidGlbMagic(new Uint8Array(0))).toBe(false)
    expect(isValidGlbMagic(new Uint8Array([0x67, 0x6c, 0x54]))).toBe(false)
  })
})

describe('GlbUploadSection', () => {
  it('shows a validation error alert for non-GLB or oversized files and never invokes onUploadAsset', async () => {
    const onUploadAsset = jest.fn<void, [GlbAssetSubmission]>()
    render(<GlbUploadSection onUploadAsset={onUploadAsset} />)

    // Upload a PNG disguised as a .glb file.
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const fakeGlb = new File([pngBytes], 'not-a-model.glb', { type: 'model/gltf-binary' })
    fireEvent.change(screen.getByTestId('glb-upload-input'), {
      target: { files: [fakeGlb] },
    })

    await waitFor(() => {
      expect(screen.getByTestId('glb-upload-error')).toHaveTextContent(/not a valid binary \.glb/i)
    })
    expect(screen.queryByTestId('glb-upload-staged-file')).toBeNull()

    // Upload an oversized (> 16 MB) .glb file.
    const oversized = new File(
      [new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00])],
      'giant-tower.glb',
      { type: 'model/gltf-binary' },
    )
    Object.defineProperty(oversized, 'size', { value: MAX_GLB_UPLOAD_BYTES + 1 })
    fireEvent.change(screen.getByTestId('glb-upload-input'), {
      target: { files: [oversized] },
    })

    expect(screen.getByTestId('glb-upload-error')).toHaveTextContent(/16 MB/i)

    fireEvent.click(screen.getByTestId('glb-upload-submit'))
    expect(onUploadAsset).not.toHaveBeenCalled()
  })

  it('validates a real .glb file and submits VisualAssetDef + raw bytes to onUploadAsset', async () => {
    const onUploadAsset = jest.fn<void, [GlbAssetSubmission]>()
    render(<GlbUploadSection onUploadAsset={onUploadAsset} />)

    const glbBytes = new Uint8Array([
      0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00, 0x0c, 0x00, 0x00, 0x00,
    ])
    const validFile = new File([glbBytes], 'rooftop-chiller.glb', {
      type: 'model/gltf-binary',
    })

    fireEvent.change(screen.getByTestId('glb-upload-input'), {
      target: { files: [validFile] },
    })

    await waitFor(() => {
      expect(screen.getByTestId('glb-upload-staged-file')).toHaveTextContent('rooftop-chiller.glb')
    })
    expect(screen.queryByTestId('glb-upload-error')).toBeNull()
    // Auto-populated from filename stem.
    expect(screen.getByTestId('glb-upload-name')).toHaveValue('Rooftop Chiller')

    chooseOption('glb-upload-domain', /^Mechanical$/i)
    fireEvent.change(screen.getByTestId('glb-upload-category'), {
      target: { value: 'equipment' },
    })
    chooseOption('glb-upload-scope', /Community Catalog/i)
    chooseOption('glb-upload-license', /Apache-2\.0/i)
    fireEvent.change(screen.getByTestId('glb-upload-tags'), {
      target: { value: 'HVAC, Chiller, hvac' },
    })

    fireEvent.click(screen.getByTestId('glb-upload-submit'))

    expect(onUploadAsset).toHaveBeenCalledTimes(1)
    const submission = onUploadAsset.mock.calls[0]?.[0]
    expect(submission).toBeDefined()
    if (!submission) return

    expect(submission.scope).toBe('community')
    expect(submission.filename).toBe('rooftop-chiller.glb')
    expect(submission.bytes.byteLength).toBe(glbBytes.byteLength)
    expect(Array.from(submission.bytes)).toEqual(Array.from(glbBytes))

    expect(visualAssetRowProblems([submission.asset])).toEqual([])
    expect(submission.asset).toEqual({
      id: 'custom.rooftop_chiller',
      name: 'Rooftop Chiller',
      domain: 'mechanical',
      category: 'equipment',
      catalogKind: 'item',
      tags: ['hvac', 'chiller'],
      uri: 'data:model/gltf-binary;base64,Z2xURgIAAAAMAAAA',
      format: 'glb',
      license: 'Apache-2.0',
      source: 'community',
    })
  })
})
