/** @jest-environment node */
// @mutinybim-bare-kernel
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  buildVisualQcReport,
  computeVisualQcCoverage,
  evaluateAbsenceCheck,
  formatVisualQcCoverageSummary,
  hasUnknownCoverage,
  hasVisualQcFindings,
  parseVisualQcSnapshot,
  visualQcReportSchema,
  type VisualQcRunSnapshot,
} from '../src/editor/qc/visual-qc-coverage'

function baseCleanSnapshot(): VisualQcRunSnapshot {
  return {
    schemaVersion: 1,
    url: 'http://127.0.0.1:3356/m/showcase-demo',
    target: 'showcase-demo',
    capturedAt: '2026-12-31T00:00:00.000Z',
    expectedThemes: ['light', 'dark'],
    expectedWidthsPx: [1440],
    captures: [
      {
        id: 'cap-light-1440',
        kind: 'screenshot',
        theme: 'light',
        viewportWidthPx: 1440,
        viewportHeightPx: 900,
        capturedAtMs: 1000,
        step: 1,
      },
      {
        id: 'cap-dark-1440',
        kind: 'screenshot',
        theme: 'dark',
        viewportWidthPx: 1440,
        viewportHeightPx: 900,
        capturedAtMs: 2000,
        step: 2,
      },
    ],
    regions: [
      {
        id: 'ribbon',
        label: 'Ribbon',
        kind: 'ribbon',
        captured: true,
        tree: { walked: true, truncated: false, unwalkedSubtreeCount: 0 },
      },
      {
        id: 'sheet',
        label: 'Sheet canvas',
        kind: 'sheet',
        captured: true,
        tree: { walked: true, truncated: false, unwalkedSubtreeCount: 0 },
      },
      {
        id: 'properties-panel',
        label: 'Properties panel',
        kind: 'panel',
        captured: true,
        scroll: { totalRows: 18, visibleRows: 18, scrollHeight: 420, clientHeight: 420 },
        tree: { walked: true, truncated: false, unwalkedSubtreeCount: 0 },
      },
    ],
    requestedChecks: [
      {
        id: 'contrast',
        label: 'contrast',
        kind: 'visual',
        requiresScreenshot: true,
        viewportWidthPx: 1440,
      },
      {
        id: 'unnamed-controls',
        label: 'no unnamed controls',
        kind: 'absence',
      },
      {
        id: 'clipped-text',
        label: 'no clipped text',
        kind: 'absence',
      },
    ],
    findings: [],
  }
}

describe('computeVisualQcCoverage', () => {
  it('marks all regions seen and passes absence checks on a fully captured clean screen', () => {
    const snapshot = baseCleanSnapshot()
    const report = buildVisualQcReport(snapshot)

    expect(report.coverage.summary).toEqual({
      totalRegions: 3,
      seen: 3,
      partlySeen: 0,
      notSeen: 0,
      skippedChecks: 0,
      line: '3 of 3 top-level regions fully checked',
    })
    expect(report.coverage.regions.map((r) => [r.id, r.status, r.reasons])).toEqual([
      ['ribbon', 'seen', []],
      ['sheet', 'seen', []],
      ['properties-panel', 'seen', []],
    ])
    expect(report.coverage.skippedChecks).toEqual([])
    expect(report.absenceChecks).toEqual([
      expect.objectContaining({ checkId: 'unnamed-controls', outcome: 'pass', findingCount: 0 }),
      expect.objectContaining({ checkId: 'clipped-text', outcome: 'pass', findingCount: 0 }),
    ])

    const validated = visualQcReportSchema.safeParse(report)
    expect(validated.success).toBe(true)
  })

  it('marks a long scroll list (240 rows, 40 seen) as partly_seen and forces absence checks to unknown', () => {
    const snapshot: VisualQcRunSnapshot = {
      ...baseCleanSnapshot(),
      regions: [
        { id: 'ribbon', label: 'Ribbon', kind: 'ribbon', captured: true },
        {
          id: 'equipment-schedule',
          label: 'Equipment schedule',
          kind: 'panel',
          captured: true,
          scroll: { totalRows: 240, visibleRows: 40, scrollHeight: 7200, clientHeight: 400 },
        },
      ],
    }

    const coverage = computeVisualQcCoverage(snapshot)
    const schedule = coverage.regions.find((r) => r.id === 'equipment-schedule')
    expect(schedule).toMatchObject({
      status: 'partly_seen',
      reasons: ['240 rows, 40 seen'],
    })

    const absence = evaluateAbsenceCheck(coverage, [], {
      checkId: 'unnamed-controls',
      label: 'no unnamed controls',
    })
    expect(absence.outcome).toBe('unknown')
    expect(absence.incompleteRegionIds).toEqual(['equipment-schedule'])
    expect(absence.reasons).toEqual([
      'Equipment schedule is partly_seen (240 rows, 40 seen)',
    ])

    // Narrowing the absence check to only the fully seen ribbon still passes.
    const ribbonOnly = evaluateAbsenceCheck(coverage, [], {
      checkId: 'unnamed-controls',
      regionIds: ['ribbon'],
    })
    expect(ribbonOnly.outcome).toBe('pass')
  })

  it('handles pixel-only scroll overflow with rounding tolerance', () => {
    const snapshot: VisualQcRunSnapshot = {
      ...baseCleanSnapshot(),
      regions: [
        {
          id: 'exact-fit',
          label: 'Exact fit panel',
          kind: 'panel',
          captured: true,
          scroll: { scrollHeight: 402, clientHeight: 400, scrollWidth: 301, clientWidth: 300 },
        },
        {
          id: 'tall-panel',
          label: 'Tall panel',
          kind: 'panel',
          captured: true,
          scroll: { scrollHeight: 1600, clientHeight: 400 },
        },
      ],
    }

    const coverage = computeVisualQcCoverage(snapshot)
    expect(coverage.regions.find((r) => r.id === 'exact-fit')?.status).toBe('seen')
    expect(coverage.regions.find((r) => r.id === 'tall-panel')).toMatchObject({
      status: 'partly_seen',
      reasons: ['1600 px tall, 400 px visible'],
    })
  })

  it('marks truncated accessibility/DOM trees as partly_seen ("subtree not walked") and returns unknown for absence checks', () => {
    const snapshot: VisualQcRunSnapshot = {
      ...baseCleanSnapshot(),
      regions: [
        {
          id: 'model-tree',
          label: 'Model tree',
          kind: 'panel',
          captured: true,
          tree: { walked: true, truncated: true, nodeLimit: 500, walkedNodeCount: 500 },
        },
        {
          id: 'inspector',
          label: 'Inspector',
          kind: 'panel',
          captured: true,
          unwalkedSubtreeCount: 3,
        },
      ],
    }

    const coverage = computeVisualQcCoverage(snapshot)
    expect(coverage.regions.find((r) => r.id === 'model-tree')).toMatchObject({
      status: 'partly_seen',
      reasons: ['subtree not walked'],
    })
    expect(coverage.regions.find((r) => r.id === 'inspector')).toMatchObject({
      status: 'partly_seen',
      reasons: ['subtree not walked'],
    })

    const absence = evaluateAbsenceCheck(coverage, [], { checkId: 'unnamed-controls' })
    expect(absence.outcome).toBe('unknown')
    expect(absence.incompleteRegionIds).toEqual(['model-tree', 'inspector'])
  })

  it('marks dialogs and menus opening after capture as not_seen (both explicit and timestamp-inferred)', () => {
    const snapshot: VisualQcRunSnapshot = {
      ...baseCleanSnapshot(),
      regions: [
        { id: 'ribbon', label: 'Ribbon', kind: 'ribbon', captured: true },
        {
          id: 'export-dialog',
          label: 'Export dialog',
          kind: 'dialog',
          openedAfterCapture: true,
        },
        {
          id: 'context-menu',
          label: 'Canvas context menu',
          kind: 'menu',
          appearedAtMs: 5000,
        },
      ],
    }

    const coverage = computeVisualQcCoverage(snapshot)
    expect(coverage.regions.find((r) => r.id === 'export-dialog')).toMatchObject({
      status: 'not_seen',
      reasons: ['dialog opened after capture'],
    })
    expect(coverage.regions.find((r) => r.id === 'context-menu')).toMatchObject({
      status: 'not_seen',
      reasons: ['menu opened after capture'],
    })

    const absence = evaluateAbsenceCheck(coverage, [], { checkId: 'clipped-text' })
    expect(absence.outcome).toBe('unknown')
    expect(absence.incompleteRegionIds).toEqual(['export-dialog', 'context-menu'])
  })

  it('marks collapsed panels as not_seen even when the viewport was screenshotted', () => {
    const snapshot: VisualQcRunSnapshot = {
      ...baseCleanSnapshot(),
      regions: [
        { id: 'ribbon', label: 'Ribbon', kind: 'ribbon', captured: true },
        {
          id: 'views-panel',
          label: 'Views & Sheets panel',
          kind: 'panel',
          captured: true,
          collapsed: true,
        },
      ],
    }

    const coverage = computeVisualQcCoverage(snapshot)
    expect(coverage.regions.find((r) => r.id === 'views-panel')).toMatchObject({
      status: 'not_seen',
      reasons: ['collapsed panel'],
    })

    const absence = evaluateAbsenceCheck(coverage, [], { checkId: 'unnamed-controls' })
    expect(absence.outcome).toBe('unknown')
    expect(absence.incompleteRegionIds).toEqual(['views-panel'])
  })

  it('reports missing 1024 px screenshot in skippedChecks instead of silent skip', () => {
    const snapshot: VisualQcRunSnapshot = {
      ...baseCleanSnapshot(),
      requestedChecks: [
        {
          id: 'contrast-1024',
          label: 'contrast',
          kind: 'visual',
          requiresScreenshot: true,
          viewportWidthPx: 1024,
        },
        {
          id: 'unnamed-controls',
          label: 'unnamed controls',
          kind: 'absence',
        },
      ],
    }

    const coverage = computeVisualQcCoverage(snapshot)
    expect(coverage.skippedChecks).toEqual([
      {
        checkId: 'contrast-1024',
        label: 'contrast',
        reason: 'contrast not checked: no screenshot at 1024 px',
        viewportWidthPx: 1024,
      },
    ])

    // An absence check whose checkId was skipped must also report unknown.
    const skippedAbsence = evaluateAbsenceCheck(coverage, [], {
      checkId: 'contrast-1024',
      label: 'no contrast failures at 1024 px',
    })
    expect(skippedAbsence.outcome).toBe('unknown')
    expect(skippedAbsence.reasons).toContain('contrast not checked: no screenshot at 1024 px')
  })

  it('produces the exact summary line and formatted text for mixed coverage reports', () => {
    const snapshot: VisualQcRunSnapshot = {
      ...baseCleanSnapshot(),
      regions: [
        { id: 'ribbon', label: 'Ribbon', kind: 'ribbon', captured: true },
        { id: 'sheet', label: 'Sheet canvas', kind: 'sheet', captured: true },
        {
          id: 'properties',
          label: 'Properties panel',
          kind: 'panel',
          captured: true,
          scroll: { totalRows: 240, visibleRows: 40 },
        },
        {
          id: 'tree',
          label: 'Model tree',
          kind: 'panel',
          captured: true,
          tree: { truncated: true },
        },
        {
          id: 'export-dialog',
          label: 'Export dialog',
          kind: 'dialog',
          openedAfterCapture: true,
        },
      ],
      requestedChecks: [
        {
          id: 'contrast-1024',
          label: 'contrast',
          requiresScreenshot: true,
          viewportWidthPx: 1024,
        },
        {
          id: 'unnamed-controls',
          label: 'no unnamed controls',
          kind: 'absence',
        },
      ],
    }

    const report = buildVisualQcReport(snapshot)
    expect(report.coverage.summary).toEqual({
      totalRegions: 5,
      seen: 2,
      partlySeen: 2,
      notSeen: 1,
      skippedChecks: 1,
      line: '2 of 5 top-level regions fully checked (2 partly seen, 1 not seen); 1 check not run',
    })

    const text = formatVisualQcCoverageSummary(report)
    expect(text).toContain(
      'Visual QC coverage: 2 of 5 top-level regions fully checked (2 partly seen, 1 not seen); 1 check not run',
    )
    expect(text).toContain('[seen]        Ribbon (ribbon)')
    expect(text).toContain('[partly_seen] Properties panel (panel) — 240 rows, 40 seen')
    expect(text).toContain('[partly_seen] Model tree (panel) — subtree not walked')
    expect(text).toContain('[not_seen]    Export dialog (dialog) — dialog opened after capture')
    expect(text).toContain('- contrast not checked: no screenshot at 1024 px')
    expect(text).toContain('[unknown] no unnamed controls')
  })

  it('returns fail when findings exist even if some regions are partly_seen, and unknown for unobserved regions', () => {
    const snapshot: VisualQcRunSnapshot = {
      ...baseCleanSnapshot(),
      regions: [
        { id: 'ribbon', label: 'Ribbon', kind: 'ribbon', captured: true },
        {
          id: 'properties',
          label: 'Properties panel',
          kind: 'panel',
          captured: true,
          scroll: { totalRows: 240, visibleRows: 40 },
        },
      ],
      findings: [
        {
          checkId: 'unnamed-controls',
          regionId: 'ribbon',
          severity: 'error',
          message: 'Button in Ribbon has no accessible name',
        },
      ],
    }

    const coverage = computeVisualQcCoverage(snapshot)
    const failed = evaluateAbsenceCheck(coverage, snapshot.findings ?? [], {
      checkId: 'unnamed-controls',
    })
    expect(failed.outcome).toBe('fail')
    expect(failed.findingCount).toBe(1)
    expect(failed.incompleteRegionIds).toEqual(['properties'])
    expect(failed.reasons).toEqual([
      'Button in Ribbon has no accessible name',
      'Properties panel is partly_seen (240 rows, 40 seen)',
    ])

    const missingRegion = evaluateAbsenceCheck(coverage, [], {
      checkId: 'clipped-text',
      regionIds: ['nonexistent-panel'],
    })
    expect(missingRegion.outcome).toBe('unknown')
    expect(missingRegion.incompleteRegionIds).toEqual(['nonexistent-panel'])
    expect(missingRegion.reasons).toEqual(['region "nonexistent-panel" was not observed'])

    const emptyCoverage = computeVisualQcCoverage({ captures: [], regions: [] })
    const emptyAbsence = evaluateAbsenceCheck(emptyCoverage, [], { checkId: 'clipped-text' })
    expect(emptyAbsence.outcome).toBe('unknown')
    expect(emptyAbsence.reasons).toEqual(['no regions were observed'])
  })

  it('rejects malformed snapshots cleanly with Zod validation and preserves extra fields with looseObject', () => {
    const notObject = parseVisualQcSnapshot('not-an-object', 'fixture.json')
    expect(notObject.ok).toBe(false)
    if (!notObject.ok) {
      expect(notObject.error).toContain('Invalid fixture.json')
    }

    const missingFields = parseVisualQcSnapshot({ captures: [] }, 'bad.json')
    expect(missingFields.ok).toBe(false)
    if (!missingFields.ok) {
      expect(missingFields.error).toContain('regions')
    }

    const negativeRows = parseVisualQcSnapshot({
      captures: [],
      regions: [{ id: 'p', label: 'Panel', kind: 'panel', scroll: { totalRows: -5, visibleRows: 10 } }],
    })
    expect(negativeRows.ok).toBe(false)

    const duplicateIds = parseVisualQcSnapshot({
      captures: [],
      regions: [
        { id: 'ribbon', label: 'Ribbon A', kind: 'ribbon', captured: true },
        { id: 'ribbon', label: 'Ribbon B', kind: 'ribbon', captured: true },
      ],
    })
    expect(duplicateIds.ok).toBe(false)
    if (!duplicateIds.ok) {
      expect(duplicateIds.error).toContain('duplicate region id')
    }

    expect(() =>
      computeVisualQcCoverage({ captures: [], regions: [{ id: '', label: 'Bad', kind: 'panel' }] }),
    ).toThrow(/Invalid Visual QC snapshot/)

    // Forward-compatibility: unknown extra properties pass through untouched.
    const withExtras = parseVisualQcSnapshot({
      ...baseCleanSnapshot(),
      futureRunnerVersion: '2.0',
      findings: [
        {
          checkId: 'unnamed-controls',
          regionId: 'ribbon',
          severity: 'warning',
          message: 'Extra fields stay intact',
          axNodeId: 'node-42',
        },
      ],
    })
    expect(withExtras.ok).toBe(true)
    if (withExtras.ok) {
      const report = buildVisualQcReport(withExtras.snapshot)
      expect(report.findings[0]).toMatchObject({ axNodeId: 'node-42' })
    }
  })

  it('reports missing theme+width contrast checks explicitly and renders findings beside coverage', () => {
    const snapshot: VisualQcRunSnapshot = {
      ...baseCleanSnapshot(),
      expectedThemes: ['light', 'dark'],
      expectedWidthsPx: [1440, 1024],
      requestedChecks: [
        {
          id: 'contrast-dark-1024',
          label: 'contrast',
          kind: 'visual',
          requiresScreenshot: true,
          theme: 'dark',
          viewportWidthPx: 1024,
        },
        {
          id: 'unnamed-controls',
          label: 'no unnamed controls',
          kind: 'absence',
        },
      ],
      findings: [
        {
          checkId: 'unnamed-controls',
          regionId: 'ribbon',
          severity: 'error',
          message: 'Overflow button missing accessible name',
        },
      ],
    }

    const report = buildVisualQcReport(snapshot)
    expect(report.coverage.skippedChecks).toEqual([
      {
        checkId: 'contrast-dark-1024',
        label: 'contrast',
        reason: 'contrast not checked: no dark screenshot at 1024 px',
        theme: 'dark',
        viewportWidthPx: 1024,
      },
    ])
    expect(hasVisualQcFindings(report)).toBe(true)
    expect(hasUnknownCoverage(report)).toBe(true)

    const text = formatVisualQcCoverageSummary(report)
    expect(text).toContain('contrast not checked: no dark screenshot at 1024 px')
    expect(text).toContain('Findings (1):')
    expect(text).toContain('[error] unnamed-controls [ribbon]: Overflow button missing accessible name')
  })

  it('evaluates the committed live Showcase coverage fixture with honest partial coverage and unknown absence verdicts', () => {
    const fixturePath = path.resolve(__dirname, 'fixtures/showcase-visual-qc-coverage.json')
    const raw: unknown = JSON.parse(readFileSync(fixturePath, 'utf8'))
    const parsed = parseVisualQcSnapshot(raw, fixturePath)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const report = buildVisualQcReport(parsed.snapshot)
    expect(visualQcReportSchema.safeParse(report).success).toBe(true)
    expect(report.target).toBe('showcase-demo')
    expect(report.findings).toEqual([])
    expect(report.coverage.skippedChecks).toEqual([])
    expect(report.coverage.summary).toEqual({
      totalRegions: 4,
      seen: 1,
      partlySeen: 3,
      notSeen: 0,
      skippedChecks: 0,
      line: '1 of 4 top-level regions fully checked (3 partly seen)',
    })
    expect(report.coverage.regions.map((r) => [r.id, r.status, r.reasons])).toEqual([
      ['ribbon', 'partly_seen', ['tool-tray: 16 rows, 14 seen']],
      ['sheet', 'partly_seen', ['subtree not walked']],
      ['explorer', 'partly_seen', ['Browser: 305 rows, 24 seen']],
      ['inspector', 'seen', []],
    ])
    expect(report.absenceChecks?.map((c) => [c.checkId, c.outcome])).toEqual([
      ['unnamed-controls', 'unknown'],
      ['clipped-text', 'unknown'],
    ])
    expect(hasVisualQcFindings(report)).toBe(false)
    expect(hasUnknownCoverage(report)).toBe(true)

    // Narrowing an absence check strictly to the fully-seen Properties panel still passes.
    const inspectorAbsence = evaluateAbsenceCheck(report.coverage, report.findings, {
      checkId: 'unnamed-controls',
      regionIds: ['inspector'],
    })
    expect(inspectorAbsence.outcome).toBe('pass')
  })
})
