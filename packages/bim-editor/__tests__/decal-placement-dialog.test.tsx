/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { SurfaceDecal } from '@permitzip/bim-kernel'
import { DecalPlacementDialog } from '../src/editor/lighting/DecalPlacementDialog'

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

function openDecalDialog() {
  fireEvent.click(screen.getByTestId('decal-placement-trigger'))
  return screen.getByTestId('decal-placement-dialog')
}

function chooseSelectOption(testId: string, optionLabel: RegExp) {
  fireEvent.keyDown(screen.getByTestId(testId), { key: 'Enter' })
  fireEvent.keyDown(screen.getByRole('option', { name: optionLabel }), { key: 'Enter' })
}

const INITIAL_DECALS: readonly SurfaceDecal[] = [
  {
    id: 'decal-main-entry',
    label: 'Main Entry Sign',
    kind: 'signage',
    imageUri: 'preset:signage',
    positionMm: { x: 4000, y: 0, z: 2400 },
    normal: { x: 0, y: -1, z: 0 },
    widthMm: 2400,
    heightMm: 1200,
  },
  {
    id: 'decal-lobby-mural',
    label: 'Lobby Mural',
    kind: 'artwork',
    imageUri: 'https://assets.example.test/mural.png',
    positionMm: { x: 1500, y: 3000, z: 1800 },
    normal: { x: 1, y: 0, z: 0 },
    widthMm: 3000,
    heightMm: 1500,
  },
]

describe('DecalPlacementDialog', () => {
  it('opens the dialog from the trigger and lists initial decals with kind badges', () => {
    render(<DecalPlacementDialog decals={INITIAL_DECALS} onSaveDecals={jest.fn()} />)

    expect(screen.queryByTestId('decal-placement-dialog')).toBeNull()
    const trigger = screen.getByTestId('decal-placement-trigger')
    expect(trigger).toHaveTextContent('Decals')

    const dialog = openDecalDialog()
    expect(dialog).toBeInTheDocument()

    expect(within(dialog).getByText('Main Entry Sign')).toBeInTheDocument()
    expect(within(dialog).getByText('signage')).toBeInTheDocument()
    expect(within(dialog).getByText('2.4 × 1.2 m')).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Remove decal Main Entry Sign' }),
    ).toBeInTheDocument()

    expect(within(dialog).getByText('Lobby Mural')).toBeInTheDocument()
    expect(within(dialog).getByText('artwork')).toBeInTheDocument()
    expect(within(dialog).getByText('3 × 1.5 m')).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Remove decal Lobby Mural' }),
    ).toBeInTheDocument()

    expect(within(dialog).getByTestId('decal-uri-input')).toHaveValue('preset:signage')
  })

  it('adds a validated signage decal converting metres to mm and invokes onSaveDecals on save', async () => {
    const onSaveDecals = jest.fn<void, [readonly SurfaceDecal[]]>()

    render(<DecalPlacementDialog decals={INITIAL_DECALS} onSaveDecals={onSaveDecals} />)

    const dialog = openDecalDialog()

    // Empty label triggers validation Alert without mutating the working list.
    fireEvent.click(within(dialog).getByTestId('decal-add-btn'))
    expect(within(dialog).getByTestId('decal-form-error')).toHaveTextContent(/label/i)

    fireEvent.change(within(dialog).getByTestId('decal-label-input'), {
      target: { value: 'Wayfinding Plaque' },
    })
    chooseSelectOption('decal-kind-select', /Signage/i)
    chooseSelectOption('decal-orientation-select', /North Wall/i)
    fireEvent.change(within(dialog).getByTestId('decal-uri-input'), {
      target: { value: 'preset:signage' },
    })
    fireEvent.change(within(dialog).getByTestId('decal-pos-x'), { target: { value: '2.5' } })
    fireEvent.change(within(dialog).getByTestId('decal-pos-y'), { target: { value: '-1.25' } })
    fireEvent.change(within(dialog).getByTestId('decal-pos-z'), { target: { value: '1.8' } })
    fireEvent.change(within(dialog).getByTestId('decal-width'), { target: { value: '1.5' } })
    fireEvent.change(within(dialog).getByTestId('decal-height'), { target: { value: '0.75' } })

    fireEvent.click(within(dialog).getByTestId('decal-add-btn'))
    expect(within(dialog).queryByTestId('decal-form-error')).toBeNull()
    expect(within(dialog).getByText('Wayfinding Plaque')).toBeInTheDocument()
    expect(within(dialog).getByText('1.5 × 0.75 m')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByTestId('decal-save-btn'))

    expect(onSaveDecals).toHaveBeenCalledTimes(1)
    const saved = onSaveDecals.mock.calls[0]?.[0]
    expect(saved).toBeDefined()
    if (!saved) throw new Error('Expected saved decals array')

    expect(saved).toHaveLength(3)
    const added = saved[2]
    expect(added).toBeDefined()
    expect(added?.label).toBe('Wayfinding Plaque')
    expect(added?.kind).toBe('signage')
    expect(added?.imageUri).toBe('preset:signage')
    expect(added?.positionMm).toEqual({ x: 2500, y: -1250, z: 1800 })
    expect(added?.normal).toEqual({ x: 0, y: 1, z: 0 })
    expect(added?.widthMm).toBe(1500)
    expect(added?.heightMm).toBe(750)

    await waitFor(() => {
      expect(screen.queryByTestId('decal-placement-dialog')).toBeNull()
    })
  })

  it('says so when the 3D view could not load the image address', () => {
    render(<DecalPlacementDialog decals={INITIAL_DECALS} onSaveDecals={jest.fn()} />)
    const dialog = openDecalDialog()
    const add = (uri: string) => {
      fireEvent.change(within(dialog).getByTestId('decal-label-input'), { target: { value: 'Door Sign' } })
      fireEvent.change(within(dialog).getByTestId('decal-uri-input'), { target: { value: uri } })
      fireEvent.click(within(dialog).getByTestId('decal-add-btn'))
    }
    add('//cdn.example.com/sign.png')
    expect(within(dialog).getByTestId('decal-form-error')).toHaveTextContent(/Image URI must be/)
    expect(within(dialog).queryByText('Door Sign')).toBeNull()
    add('/files/sign.png')
    expect(within(dialog).queryByTestId('decal-form-error')).toBeNull()
    expect(within(dialog).getByText('Door Sign')).toBeInTheDocument()
  })

  it('removes an existing decal and saves the remaining decals', async () => {
    const onSaveDecals = jest.fn<void, [readonly SurfaceDecal[]]>()

    render(<DecalPlacementDialog decals={INITIAL_DECALS} onSaveDecals={onSaveDecals} />)

    const dialog = openDecalDialog()
    expect(within(dialog).getByText('Main Entry Sign')).toBeInTheDocument()
    expect(within(dialog).getByText('Lobby Mural')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove decal Main Entry Sign' }))

    expect(within(dialog).queryByText('Main Entry Sign')).toBeNull()
    expect(within(dialog).getByText('Lobby Mural')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByTestId('decal-save-btn'))

    expect(onSaveDecals).toHaveBeenCalledTimes(1)
    const saved = onSaveDecals.mock.calls[0]?.[0]
    expect(saved).toEqual([INITIAL_DECALS[1]])

    await waitFor(() => {
      expect(screen.queryByTestId('decal-placement-dialog')).toBeNull()
    })
  })
})
