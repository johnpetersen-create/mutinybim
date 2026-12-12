/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { DemElevationGrid, SiteContextProviderBundle } from '@permitzip/bim-kernel'
import type { EditorDataAnswer, EditorSiteContextPort } from '@permitzip/bim-editor-host'
import {
  SiteContextImportDialog,
  type SiteContextApplyPayload,
} from '../src/editor/lighting/SiteContextImportDialog'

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

function openSiteContextDialog() {
  fireEvent.click(screen.getByTestId('site-context-trigger'))
  return screen.getByTestId('site-context-dialog')
}

function activateTab(testId: string) {
  const trigger = screen.getByTestId(testId)
  fireEvent.mouseDown(trigger, { button: 0 })
  fireEvent.click(trigger)
}

function makeJsonAnswer(body: unknown, status = 200): EditorDataAnswer {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

const SF_BOUNDS = {
  south: 37.7739,
  west: -122.4208,
  north: 37.7759,
  east: -122.418,
} as const

const MOCK_DEM_GRID: DemElevationGrid = {
  cols: 3,
  rows: 3,
  boundsWgs84: SF_BOUNDS,
  elevationsM: [15.2, 15.0, 14.8, 14.9, 14.5, 14.2, 14.4, 14.0, 13.8],
}

const MOCK_PROVIDER_BUNDLE: SiteContextProviderBundle = {
  buildingsGeoJson: {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id: 'bldg-east',
        properties: { name: 'East Office', height: '18 m' },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-122.419, 37.7748],
              [-122.4187, 37.7748],
              [-122.4187, 37.775],
              [-122.419, 37.775],
              [-122.419, 37.7748],
            ],
          ],
        },
      },
      {
        type: 'Feature',
        id: 'bldg-west',
        properties: { name: 'West Annex', 'building:levels': 4 },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-122.4201, 37.7748],
              [-122.4198, 37.7748],
              [-122.4198, 37.775],
              [-122.4201, 37.775],
              [-122.4201, 37.7748],
            ],
          ],
        },
      },
    ],
  },
  demGrid: MOCK_DEM_GRID,
  imagery: {
    uri: 'https://tiles.example.test/sf-ortho.png',
    boundsWgs84: SF_BOUNDS,
    opacity: 0.9,
  },
  provider: 'osm-overture',
  attribution: '© OpenStreetMap contributors',
}

const SAMPLE_IMPORT_GEOJSON = JSON.stringify({
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'origin-parcel',
      properties: { name: 'Subject Parcel Footprint', height: '12 m' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-74.00602, 40.71279],
            [-74.00594, 40.71279],
            [-74.00594, 40.71285],
            [-74.00602, 40.71285],
            [-74.00602, 40.71279],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      id: 'north-tower',
      properties: { name: 'North Context Tower', height: '24 m' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-74.00615, 40.71325],
            [-74.00585, 40.71325],
            [-74.00585, 40.71345],
            [-74.00615, 40.71345],
            [-74.00615, 40.71325],
          ],
        ],
      },
    },
  ],
})

describe('SiteContextImportDialog', () => {
  it('opens the dialog from the trigger pre-populated with initial site coordinates', () => {
    render(
      <SiteContextImportDialog
        initialLatitudeDeg={37.7749}
        initialLongitudeDeg={-122.4194}
        initialTrueNorthDeg={12.5}
        defaultRadiusM={200}
        onApply={jest.fn()}
      />,
    )

    expect(screen.queryByTestId('site-context-dialog')).toBeNull()
    const trigger = screen.getByTestId('site-context-trigger')
    expect(trigger).toHaveTextContent('Site Context')

    const dialog = openSiteContextDialog()
    expect(dialog).toBeInTheDocument()
    expect(within(dialog).getByTestId('site-context-tab-fetch')).toBeInTheDocument()
    expect(within(dialog).getByTestId('site-context-tab-geojson')).toBeInTheDocument()
    expect(within(dialog).getByTestId('site-context-lat')).toHaveValue(37.7749)
    expect(within(dialog).getByTestId('site-context-lon')).toHaveValue(-122.4194)
    expect(within(dialog).getByTestId('site-context-north')).toHaveValue(12.5)
    expect(within(dialog).getByTestId('site-context-radius')).toHaveValue(200)
    expect(within(dialog).getByTestId('site-context-apply')).toBeDisabled()
  })

  it('fetches via siteContextPort, shows preview counts, and applies parsed massing, imagery, and DEM', async () => {
    const fetchContext = jest.fn<
      ReturnType<EditorSiteContextPort['fetchContext']>,
      Parameters<EditorSiteContextPort['fetchContext']>
    >(async () => makeJsonAnswer(MOCK_PROVIDER_BUNDLE))
    const siteContextPort: EditorSiteContextPort = { fetchContext }
    const onApply = jest.fn<void, [SiteContextApplyPayload]>()

    render(
      <SiteContextImportDialog
        initialOrigin={{
          latitudeDeg: 37.7749,
          longitudeDeg: -122.4194,
          trueNorthDeg: 10,
          elevationMm: 12000,
        }}
        siteContextPort={siteContextPort}
        onApply={onApply}
      />,
    )

    openSiteContextDialog()
    fireEvent.click(screen.getByTestId('site-context-fetch-btn'))

    const preview = await screen.findByTestId('site-context-preview')
    expect(fetchContext).toHaveBeenCalledTimes(1)
    expect(fetchContext).toHaveBeenCalledWith({
      latitudeDeg: 37.7749,
      longitudeDeg: -122.4194,
      radiusM: 150,
      layers: ['buildings', 'terrain', 'imagery'],
      elevationMm: 12000,
    })

    expect(within(preview).getByTestId('site-context-preview-buildings')).toHaveTextContent(
      '2 buildings',
    )
    expect(within(preview).getByTestId('site-context-preview-dem')).toHaveTextContent('DEM 3×3')
    expect(within(preview).getByTestId('site-context-preview-imagery')).toHaveTextContent(
      'Imagery ready',
    )
    expect(within(preview).getByTestId('site-context-preview-provider')).toHaveTextContent(
      'osm-overture',
    )
    expect(within(preview).getByTestId('site-context-preview-attribution')).toHaveTextContent(
      '© OpenStreetMap contributors',
    )

    const applyButton = screen.getByTestId('site-context-apply')
    expect(applyButton).not.toBeDisabled()
    fireEvent.click(applyButton)

    expect(onApply).toHaveBeenCalledTimes(1)
    const payload = onApply.mock.calls[0]?.[0]
    expect(payload).toBeDefined()
    if (!payload) throw new Error('Expected SiteContextApplyPayload')

    expect(payload.latitudeDeg).toBe(37.7749)
    expect(payload.longitudeDeg).toBe(-122.4194)
    expect(payload.trueNorthDeg).toBe(10)
    expect(payload.elevationMm).toBe(12000)
    expect(payload.attribution).toBe('© OpenStreetMap contributors')
    expect(payload.demGrid).toEqual(MOCK_DEM_GRID)

    const massing = payload.visualContextPatch.surroundingMassing
    expect(massing).toHaveLength(2)
    const byLabel = new Map((massing ?? []).map((item) => [item.label, item]))
    expect(byLabel.get('East Office')?.heightMm).toBe(18000)
    expect(byLabel.get('East Office')?.outline.length).toBeGreaterThanOrEqual(3)
    expect(byLabel.get('West Annex')?.heightMm).toBe(14400)

    const drape = payload.visualContextPatch.imageryDrape
    expect(drape).toBeDefined()
    expect(drape?.uri).toBe('https://tiles.example.test/sf-ortho.png')
    expect(drape?.opacity).toBe(0.9)
    expect(drape ? drape.boundsMm.maxX - drape.boundsMm.minX : 0).toBeGreaterThan(0)
    expect(drape ? drape.boundsMm.maxY - drape.boundsMm.minY : 0).toBeGreaterThan(0)

    await waitFor(() => {
      expect(screen.queryByTestId('site-context-dialog')).toBeNull()
    })
  })

  it('falls back to deterministic offline site context when the provider returns an error', async () => {
    const siteContextPort: EditorSiteContextPort = {
      fetchContext: jest.fn(async () => makeJsonAnswer({ error: 'upstream unavailable' }, 503)),
    }
    const onApply = jest.fn<void, [SiteContextApplyPayload]>()

    render(
      <SiteContextImportDialog
        initialLatitudeDeg={40.7128}
        initialLongitudeDeg={-74.006}
        siteContextPort={siteContextPort}
        onApply={onApply}
      />,
    )

    openSiteContextDialog()
    fireEvent.click(screen.getByTestId('site-context-fetch-btn'))

    const preview = await screen.findByTestId('site-context-preview')
    expect(screen.getByTestId('site-context-fetch-error')).toHaveTextContent(
      /HTTP 503.*offline site context fallback/i,
    )
    expect(within(preview).getByTestId('site-context-preview-buildings')).toHaveTextContent(
      '8 buildings',
    )
    expect(within(preview).getByTestId('site-context-preview-dem')).toHaveTextContent('DEM 13×13')
    expect(within(preview).getByTestId('site-context-preview-imagery')).toHaveTextContent(
      'Imagery ready',
    )
    expect(within(preview).getByTestId('site-context-preview-provider')).toHaveTextContent(
      'local-synthetic',
    )
  })

  it('imports pasted GeoJSON building footprints with exclusion radius filtering and applies them', async () => {
    const onApply = jest.fn<void, [SiteContextApplyPayload]>()

    render(
      <SiteContextImportDialog
        initialLatitudeDeg={40.7128}
        initialLongitudeDeg={-74.006}
        initialTrueNorthDeg={0}
        onApply={onApply}
      />,
    )

    openSiteContextDialog()
    activateTab('site-context-tab-geojson')

    const textarea = screen.getByTestId('site-context-geojson-input')
    fireEvent.change(textarea, { target: { value: '{not valid json' } })
    expect(screen.getByTestId('site-context-geojson-error')).toHaveTextContent(/Invalid JSON/i)
    expect(screen.getByTestId('site-context-apply')).toBeDisabled()

    fireEvent.change(textarea, { target: { value: SAMPLE_IMPORT_GEOJSON } })
    expect(screen.getByTestId('site-context-geojson-summary')).toHaveTextContent(
      '2 footprints parsed',
    )

    // Exclude the footprint centered near the project origin.
    fireEvent.change(screen.getByTestId('site-context-exclude-radius'), {
      target: { value: '25' },
    })
    expect(screen.getByTestId('site-context-geojson-summary')).toHaveTextContent(
      '1 footprint parsed',
    )

    const applyButton = screen.getByTestId('site-context-apply')
    expect(applyButton).not.toBeDisabled()
    fireEvent.click(applyButton)

    expect(onApply).toHaveBeenCalledTimes(1)
    const payload = onApply.mock.calls[0]?.[0]
    expect(payload).toBeDefined()
    if (!payload) throw new Error('Expected SiteContextApplyPayload')

    expect(payload.latitudeDeg).toBe(40.7128)
    expect(payload.longitudeDeg).toBe(-74.006)
    expect(payload.trueNorthDeg).toBe(0)
    expect(payload.demGrid).toBeUndefined()
    expect(payload.visualContextPatch.surroundingMassing).toHaveLength(1)

    const imported = payload.visualContextPatch.surroundingMassing?.[0]
    expect(imported).toBeDefined()
    expect(imported?.label).toBe('North Context Tower')
    expect(imported?.heightMm).toBe(24000)
    expect(imported?.outline).toHaveLength(4)

    await waitFor(() => {
      expect(screen.queryByTestId('site-context-dialog')).toBeNull()
    })
  })
})
