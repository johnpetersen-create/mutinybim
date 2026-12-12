/** @jest-environment jsdom */
import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import {
  DEFAULT_SITE,
  dayOfYearFromMonthDay,
  solarPositionForSite,
  type SiteFrame,
} from '@permitzip/bim-kernel'
import {
  AtmosphereControlsPopover,
  DEFAULT_ATMOSPHERE_CONTROLS_VALUE,
  formatSolarTimeHours,
  monthDayFromDayOfYear,
  type AtmosphereControlsValue,
} from '../src/editor/lighting/AtmosphereControlsPopover'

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

const RICHMOND_SITE: SiteFrame = {
  ...DEFAULT_SITE,
  location: {
    latitudeDeg: 37.5407,
    longitudeDeg: -77.436,
    timeZoneOffsetHours: -5,
    elevationMm: 50_000,
  },
  trueNorthDeg: 12,
}

function chooseOption(testId: string, option: RegExp) {
  fireEvent.keyDown(screen.getByTestId(testId), { key: 'Enter' })
  fireEvent.keyDown(screen.getByRole('option', { name: option }), { key: 'Enter' })
}

function sliderThumb(testId: string): HTMLElement {
  return within(screen.getByTestId(testId)).getByRole('slider')
}

interface HarnessProps {
  readonly initial?: Partial<AtmosphereControlsValue>
  readonly site?: SiteFrame
  readonly onChangeSpy?: (next: AtmosphereControlsValue) => void
}

function ControlledAtmosphereHarness({ initial, site = RICHMOND_SITE, onChangeSpy }: HarnessProps) {
  const [value, setValue] = useState<AtmosphereControlsValue>({
    ...DEFAULT_ATMOSPHERE_CONTROLS_VALUE,
    ...initial,
  })
  return (
    <AtmosphereControlsPopover
      value={value}
      site={site}
      onChange={(next) => {
        setValue(next)
        onChangeSpy?.(next)
      }}
    />
  )
}

function openAtmospherePopover() {
  fireEvent.click(screen.getByTestId('atmosphere-controls-trigger'))
  return screen.getByTestId('atmosphere-controls-popover')
}

describe('AtmosphereControlsPopover', () => {
  it('opens the popover from the compact Atmosphere trigger and renders all four sections', () => {
    render(<ControlledAtmosphereHarness />)

    expect(screen.queryByTestId('atmosphere-controls-popover')).toBeNull()
    const trigger = screen.getByTestId('atmosphere-controls-trigger')
    expect(trigger).toHaveTextContent('Atmosphere')

    const popover = openAtmospherePopover()
    expect(popover).toBeInTheDocument()
    expect(within(popover).getByText('Sun & Time of Day')).toBeInTheDocument()
    expect(within(popover).getByText('Environment & HDRI')).toBeInTheDocument()
    expect(within(popover).getByText('Interior Lighting')).toBeInTheDocument()
    expect(within(popover).getByText('Site Context Layers')).toBeInTheDocument()
    // Default mode is Presets with all 6 preset chips visible.
    expect(screen.getByTestId('atmosphere-preset-morning')).toBeInTheDocument()
    expect(screen.getByTestId('atmosphere-preset-noon')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('atmosphere-preset-afternoon')).toBeInTheDocument()
    expect(screen.getByTestId('atmosphere-preset-evening')).toBeInTheDocument()
    expect(screen.getByTestId('atmosphere-preset-night')).toBeInTheDocument()
    expect(screen.getByTestId('atmosphere-preset-night_blackout')).toBeInTheDocument()
    expect(screen.queryByTestId('atmosphere-solar-time-slider')).toBeNull()
  })

  it('switches between Preset chips and Solar Time mode and updates live solar ephemeris readout', () => {
    const spy = jest.fn<void, [AtmosphereControlsValue]>()
    render(<ControlledAtmosphereHarness onChangeSpy={spy} />)
    openAtmospherePopover()

    // Select a discrete lighting preset chip first.
    fireEvent.click(screen.getByTestId('atmosphere-preset-evening'))
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        preset: 'evening',
        useSolarTime: false,
      }),
    )
    expect(screen.getByTestId('atmosphere-preset-evening')).toHaveAttribute('aria-pressed', 'true')

    // Switch to Solar Time mode.
    fireEvent.click(screen.getByTestId('atmosphere-mode-solar'))
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        useSolarTime: true,
      }),
    )
    expect(screen.getByTestId('atmosphere-solar-controls')).toBeInTheDocument()
    expect(screen.getByTestId('atmosphere-solar-time-value')).toHaveTextContent('14:00')

    // Verify live solar readout matches kernel solarPositionForSite.
    const initialSolar = solarPositionForSite(RICHMOND_SITE, {
      localTimeHours: 14.0,
      dayOfYear: 172,
    })
    const readout = screen.getByTestId('atmosphere-solar-readout')
    expect(readout).toHaveTextContent(`${initialSolar.altitudeDeg.toFixed(1)}°`)
    expect(readout).toHaveTextContent(`${initialSolar.azimuthTrueDeg.toFixed(1)}°`)

    // Step the continuous solar time slider by +0.25 h (14:00 -> 14:15).
    const solarThumb = sliderThumb('atmosphere-solar-time-slider')
    expect(solarThumb).toHaveAttribute('aria-valuemin', '0')
    expect(solarThumb).toHaveAttribute('aria-valuemax', '24')
    fireEvent.keyDown(solarThumb, { key: 'ArrowRight' })
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        useSolarTime: true,
        localTimeHours: 14.25,
      }),
    )
    expect(screen.getByTestId('atmosphere-solar-time-value')).toHaveTextContent('14:15')

    // Change calendar Month to Dec (12), keeping Day = 21 -> winter solstice (dayOfYear = 355).
    chooseOption('atmosphere-solar-month-select', /^Dec$/)
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        dayOfYear: dayOfYearFromMonthDay(12, 21),
      }),
    )
    const winterSolar = solarPositionForSite(RICHMOND_SITE, {
      localTimeHours: 14.25,
      dayOfYear: 355,
    })
    expect(screen.getByTestId('atmosphere-solar-readout')).toHaveTextContent(
      `${winterSolar.altitudeDeg.toFixed(1)}°`,
    )

    // Change calendar Day to 1 -> Dec 1 (dayOfYear = 335).
    chooseOption('atmosphere-solar-day-select', /^1$/)
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        dayOfYear: dayOfYearFromMonthDay(12, 1),
      }),
    )

    // Switch back to Preset mode.
    fireEvent.click(screen.getByTestId('atmosphere-mode-presets'))
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        useSolarTime: false,
      }),
    )
    expect(screen.getByTestId('atmosphere-preset-chips')).toBeInTheDocument()
  })

  it('changes HDRI presets, validates and applies a custom .hdr/.exr URL, and toggles Show HDRI as Sky', () => {
    const spy = jest.fn<void, [AtmosphereControlsValue]>()
    render(<ControlledAtmosphereHarness onChangeSpy={spy} />)
    openAtmospherePopover()

    expect(screen.queryByTestId('atmosphere-hdri-url-input')).toBeNull()

    // Select a built-in HDRI preset.
    chooseOption('atmosphere-hdri-select', /Golden Hour/i)
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        hdriPreset: 'golden-hour',
      }),
    )

    // Switch to Custom HDRI preset to reveal URL input + Apply button.
    chooseOption('atmosphere-hdri-select', /Custom/i)
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        hdriPreset: 'custom',
      }),
    )
    const urlInput = screen.getByTestId('atmosphere-hdri-url-input')
    const applyBtn = screen.getByTestId('atmosphere-hdri-url-apply')

    // Reject unsafe URI schemes cleanly.
    const callsBeforeInvalid = spy.mock.calls.length
    fireEvent.change(urlInput, { target: { value: 'javascript:alert(1)' } })
    fireEvent.click(applyBtn)
    expect(screen.getByTestId('atmosphere-hdri-url-error')).toBeInTheDocument()
    expect(spy.mock.calls.length).toBe(callsBeforeInvalid)

    // Apply a valid https:// .hdr URL.
    fireEvent.change(urlInput, { target: { value: 'https://assets.example.com/studio.hdr' } })
    fireEvent.click(applyBtn)
    expect(screen.queryByTestId('atmosphere-hdri-url-error')).toBeNull()
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        hdriPreset: 'custom',
        customHdriUrl: 'https://assets.example.com/studio.hdr',
      }),
    )

    // Selecting an HDRI preset auto-enables Show HDRI as Sky; toggling turns it off then on.
    const skySwitch = screen.getByTestId('atmosphere-hdri-sky-switch')
    expect(skySwitch).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(skySwitch)
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        hdriAsBackground: false,
      }),
    )
    expect(skySwitch).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(skySwitch)
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        hdriAsBackground: true,
      }),
    )
    expect(skySwitch).toHaveAttribute('aria-checked', 'true')
  })

  it('adjusts interior luminaire dimmer, Kelvin CCT slider with Auto/Luminaire reset, and Hero Interior Shadows switch', () => {
    const spy = jest.fn<void, [AtmosphereControlsValue]>()
    render(<ControlledAtmosphereHarness onChangeSpy={spy} />)
    openAtmospherePopover()

    // Luminaire dimmer starts at 100% (1.0); ArrowRight steps +5% -> 105% (1.05).
    expect(screen.getByTestId('atmosphere-dimmer-value')).toHaveTextContent('100%')
    const dimmerThumb = sliderThumb('atmosphere-dimmer-slider')
    expect(dimmerThumb).toHaveAttribute('aria-valuemin', '0')
    expect(dimmerThumb).toHaveAttribute('aria-valuemax', '200')
    fireEvent.keyDown(dimmerThumb, { key: 'ArrowRight' })
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        emitterDimmer: 1.05,
      }),
    )
    expect(screen.getByTestId('atmosphere-dimmer-value')).toHaveTextContent('105%')

    // End key pushes dimmer to maximum 200% (2.0).
    fireEvent.keyDown(dimmerThumb, { key: 'End' })
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        emitterDimmer: 2,
      }),
    )
    expect(screen.getByTestId('atmosphere-dimmer-value')).toHaveTextContent('200%')

    // Color temperature starts at Auto / Luminaire (null), with reset disabled.
    const cctReset = screen.getByTestId('atmosphere-cct-reset')
    expect(screen.getByTestId('atmosphere-cct-value')).toHaveTextContent('Auto / Luminaire')
    expect(cctReset).toBeDisabled()

    // Stepping CCT slider engages Kelvin override (4000K + 100K = 4100K) and enables reset.
    const cctThumb = sliderThumb('atmosphere-cct-slider')
    expect(cctThumb).toHaveAttribute('aria-valuemin', '2700')
    expect(cctThumb).toHaveAttribute('aria-valuemax', '6500')
    fireEvent.keyDown(cctThumb, { key: 'ArrowRight' })
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        emitterColorTempK: 4100,
      }),
    )
    expect(screen.getByTestId('atmosphere-cct-value')).toHaveTextContent('4100K')
    expect(cctReset).not.toBeDisabled()

    // Clicking Auto / Luminaire resets emitterColorTempK back to null.
    fireEvent.click(cctReset)
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        emitterColorTempK: null,
      }),
    )
    expect(screen.getByTestId('atmosphere-cct-value')).toHaveTextContent('Auto / Luminaire')
    expect(cctReset).toBeDisabled()

    // Toggle Hero Interior Shadows switch.
    const spotShadowsSwitch = screen.getByTestId('atmosphere-spot-shadows-switch')
    expect(spotShadowsSwitch).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(spotShadowsSwitch)
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        spotShadows: true,
      }),
    )
    expect(spotShadowsSwitch).toHaveAttribute('aria-checked', 'true')
  })

  it('toggles all four Site Context Layers switches independently', () => {
    const spy = jest.fn<void, [AtmosphereControlsValue]>()
    render(<ControlledAtmosphereHarness onChangeSpy={spy} />)
    openAtmospherePopover()

    const terrainSwitch = screen.getByTestId('atmosphere-site-terrain-switch')
    const imagerySwitch = screen.getByTestId('atmosphere-site-imagery-switch')
    const massingSwitch = screen.getByTestId('atmosphere-site-massing-switch')
    const scatterSwitch = screen.getByTestId('atmosphere-site-scatter-switch')

    expect(terrainSwitch).toHaveAttribute('aria-checked', 'true')
    expect(imagerySwitch).toHaveAttribute('aria-checked', 'true')
    expect(massingSwitch).toHaveAttribute('aria-checked', 'true')
    expect(scatterSwitch).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(terrainSwitch)
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        siteLayers: { terrain: false, imagery: true, massing: true, scatter: true },
      }),
    )

    fireEvent.click(imagerySwitch)
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        siteLayers: { terrain: false, imagery: false, massing: true, scatter: true },
      }),
    )

    fireEvent.click(massingSwitch)
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        siteLayers: { terrain: false, imagery: false, massing: false, scatter: true },
      }),
    )

    fireEvent.click(scatterSwitch)
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        siteLayers: { terrain: false, imagery: false, massing: false, scatter: false },
      }),
    )

    // Re-enabling one layer leaves the others untouched.
    fireEvent.click(massingSwitch)
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        siteLayers: { terrain: false, imagery: false, massing: true, scatter: false },
      }),
    )
  })

  it('formats solar hours and round-trips calendar month/day with dayOfYear', () => {
    expect(formatSolarTimeHours(0)).toBe('00:00')
    expect(formatSolarTimeHours(6.5)).toBe('06:30')
    expect(formatSolarTimeHours(14.75)).toBe('14:45')
    expect(formatSolarTimeHours(24)).toBe('24:00')

    expect(monthDayFromDayOfYear(1)).toEqual({ month: 1, day: 1 })
    expect(monthDayFromDayOfYear(172)).toEqual({ month: 6, day: 21 })
    expect(monthDayFromDayOfYear(355)).toEqual({ month: 12, day: 21 })
    expect(monthDayFromDayOfYear(365)).toEqual({ month: 12, day: 31 })
  })
})
