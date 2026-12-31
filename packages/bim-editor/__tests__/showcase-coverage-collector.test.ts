/** @jest-environment jsdom */
// @mutinybim-bare-kernel
import { buildVisualQcReport } from '../src/editor/qc/visual-qc-coverage'
import {
  collectEditorCoveragePassFromDocument,
  mergeShowcaseCoveragePasses,
  SHOWCASE_DEFAULT_THEMES,
  SHOWCASE_DEFAULT_VIEWPORTS,
  type ShowcasePassObservation,
} from '../src/editor/qc/showcase-coverage-collector'

function defineMetrics(
  el: Element,
  metrics: {
    readonly scrollHeight?: number
    readonly clientHeight?: number
    readonly scrollWidth?: number
    readonly clientWidth?: number
  },
): void {
  if (metrics.scrollHeight !== undefined) {
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: metrics.scrollHeight })
  }
  if (metrics.clientHeight !== undefined) {
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: metrics.clientHeight })
  }
  if (metrics.scrollWidth !== undefined) {
    Object.defineProperty(el, 'scrollWidth', { configurable: true, value: metrics.scrollWidth })
  }
  if (metrics.clientWidth !== undefined) {
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: metrics.clientWidth })
  }
}

function renderShowcaseFixtureDom(options?: {
  readonly inspectorCollapsed?: boolean
  readonly explorerRows?: number
  readonly withDialog?: boolean
}): Document {
  const doc = document.implementation.createHTMLDocument('MutinyBIM Showcase')
  const rows = options?.explorerRows ?? 240
  const rowItems = Array.from({ length: rows }, (_, i) => `<div role="treeitem">Sheet ${i + 1}</div>`).join('')
  const inspectorAttr = options?.inspectorCollapsed ? 'data-collapsed="true"' : 'data-collapsed="false"'

  doc.body.innerHTML = `
    <div data-testid="building-model-root" data-phase="ready">
      <div data-testid="tool-tray" aria-label="Tool tray">
        <div data-testid="ribbon-commands" role="toolbar">
          <button type="button">Select</button>
          <button type="button">Sheet</button>
        </div>
      </div>
      <aside data-testid="building-model-rail" aria-label="Browser" data-collapsed="false">
        <div data-testid="browser-scroll" aria-label="Browser">${rowItems}</div>
      </aside>
      <div data-testid="sheet-canvas" aria-label="Sheet M-101">
        <svg><g><rect width="100" height="50"></rect></g></svg>
      </div>
      <aside data-testid="drawing-properties-rail" aria-label="Properties" ${inspectorAttr}>
        <div role="listitem">SHEET M-101</div>
        <div role="listitem">Linked records</div>
      </aside>
      ${options?.withDialog ? '<div role="dialog" aria-label="Print sheet">Print options</div>' : ''}
    </div>
  `

  const browserScroll = doc.querySelector('[data-testid="browser-scroll"]')
  if (browserScroll) {
    defineMetrics(browserScroll, {
      scrollHeight: 4800,
      clientHeight: 800,
      scrollWidth: 264,
      clientWidth: 264,
    })
  }

  return doc
}

describe('showcase-coverage-collector', () => {
  it('collects top-level editor regions, scroll extents, collapsed panels, open dialogs, and subtree truncation read-only', () => {
    const doc = renderShowcaseFixtureDom({
      inspectorCollapsed: true,
      explorerRows: 120,
      withDialog: true,
    })
    const htmlBefore = doc.body.innerHTML

    const pass = collectEditorCoveragePassFromDocument(doc, {
      captureId: 'cap-light-1440',
      theme: 'light',
      viewportWidthPx: 1440,
      viewportHeightPx: 900,
      capturedAtMs: 1000,
      step: 1,
      url: 'http://127.0.0.1:3497/m/showcase-demo',
      axNodeLimit: 50,
    })

    // Strictly read-only: DOM markup is completely unchanged.
    expect(doc.body.innerHTML).toBe(htmlBefore)

    const byId = new Map(pass.regions.map((r) => [r.id, r]))
    expect(byId.get('ribbon')).toMatchObject({ captured: true, kind: 'ribbon' })
    expect(byId.get('sheet')).toMatchObject({ captured: true, kind: 'sheet' })
    expect(byId.get('explorer')).toMatchObject({
      captured: true,
      kind: 'panel',
      scroll: {
        label: 'Browser',
        totalRows: 120,
        visibleRows: 20,
        scrollHeight: 4800,
        clientHeight: 800,
      },
      tree: {
        walked: true,
        truncated: true,
        nodeLimit: 50,
        walkedNodeCount: 50,
      },
    })
    expect((byId.get('explorer')?.tree?.unwalkedSubtreeCount ?? 0)).toBeGreaterThan(0)
    expect(byId.get('inspector')).toMatchObject({
      captured: false,
      collapsed: true,
      kind: 'panel',
    })
    expect(byId.get('dialog-print-sheet')).toMatchObject({
      label: 'Print sheet',
      kind: 'dialog',
      captured: true,
    })
  })

  it('merges a full 4-pass viewport x theme matrix and surfaces scroll, truncation, and late-dialog coverage gaps', () => {
    const passes: ShowcasePassObservation[] = []
    let step = 1

    for (const viewport of SHOWCASE_DEFAULT_VIEWPORTS) {
      for (const theme of SHOWCASE_DEFAULT_THEMES) {
        const doc = renderShowcaseFixtureDom({
          inspectorCollapsed: viewport.widthPx === 1024,
          explorerRows: 240,
        })
        passes.push(
          collectEditorCoveragePassFromDocument(doc, {
            captureId: `cap-${theme}-${viewport.widthPx}`,
            theme,
            viewportWidthPx: viewport.widthPx,
            viewportHeightPx: viewport.heightPx,
            capturedAtMs: step * 1000,
            step,
            url: 'http://127.0.0.1:3497/m/showcase-demo',
            axTruncatedByRegionId: { sheet: true },
            unwalkedSubtreeCountByRegionId: { sheet: 1500 },
          }),
        )
        step += 1
      }
    }

    const snapshot = mergeShowcaseCoveragePasses(passes, {
      capturedAt: '2026-12-31T12:30:00.000Z',
      lateRegions: [
        {
          id: 'export-dialog',
          label: 'Export dialog',
          kind: 'dialog',
          openedAfterCapture: true,
        },
      ],
    })

    const report = buildVisualQcReport(snapshot)
    expect(report.coverage.skippedChecks).toEqual([])
    expect(report.coverage.summary).toEqual({
      totalRegions: 5,
      seen: 1,
      partlySeen: 3,
      notSeen: 1,
      skippedChecks: 0,
      line: '1 of 5 top-level regions fully checked (3 partly seen, 1 not seen)',
    })

    const byId = new Map(report.coverage.regions.map((r) => [r.id, r]))
    expect(byId.get('ribbon')?.status).toBe('seen')
    expect(byId.get('sheet')).toMatchObject({
      status: 'partly_seen',
      reasons: ['subtree not walked'],
    })
    expect(byId.get('explorer')).toMatchObject({
      status: 'partly_seen',
      reasons: ['Browser: 240 rows, 40 seen'],
    })
    // Collapsed only at 1024 px => captured at 1440 px only => partly_seen ("no screenshot at 1024 px").
    expect(byId.get('inspector')).toMatchObject({
      status: 'partly_seen',
      reasons: ['no screenshot at 1024 px'],
    })
    expect(byId.get('export-dialog')).toMatchObject({
      status: 'not_seen',
      reasons: ['dialog opened after capture'],
    })
    expect(report.absenceChecks?.every((c) => c.outcome === 'unknown')).toBe(true)
  })

  it('reports skipped contrast checks when a theme or viewport width is missing from the captured passes', () => {
    const doc = renderShowcaseFixtureDom({ inspectorCollapsed: false, explorerRows: 10 })
    const browserScroll = doc.querySelector('[data-testid="browser-scroll"]')
    if (browserScroll) {
      defineMetrics(browserScroll, { scrollHeight: 300, clientHeight: 800, scrollWidth: 264, clientWidth: 264 })
    }

    const singleLightPass = collectEditorCoveragePassFromDocument(doc, {
      captureId: 'cap-light-1440',
      theme: 'light',
      viewportWidthPx: 1440,
      viewportHeightPx: 900,
    })

    const snapshot = mergeShowcaseCoveragePasses([singleLightPass], {
      expectedThemes: ['light', 'dark'],
      expectedWidthsPx: [1440, 1024],
    })

    const report = buildVisualQcReport(snapshot)
    expect(report.coverage.skippedChecks.map((s) => s.reason)).toEqual([
      'contrast not checked: no light screenshot at 1024 px',
      'contrast not checked: no dark screenshot at 1440 px',
      'contrast not checked: no dark screenshot at 1024 px',
    ])
    expect(report.coverage.summary.skippedChecks).toBe(3)
  })

  it('rejects malformed pass observations at the Zod boundary', () => {
    expect(() =>
      mergeShowcaseCoveragePasses([
        {
          captureId: '',
          theme: 'light',
          viewportWidthPx: -10,
          viewportHeightPx: 900,
          regions: [],
        },
      ]),
    ).toThrow(/Invalid Showcase coverage pass #1/)
  })
})
