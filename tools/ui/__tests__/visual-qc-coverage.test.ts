/** @jest-environment node */
// @mutinybim-bare-kernel
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { visualQcReportSchema, type VisualQcRunSnapshot } from '@permitzip/bim-editor/editor/qc/visual-qc-coverage'
import {
  DEFAULT_SHOWCASE_COVERAGE_FIXTURE,
  parseVisualQcCoverageCliArgs,
  runVisualQcCoverageCli,
} from '../visual-qc-coverage'

describe('tools/ui/visual-qc-coverage CLI', () => {
  let workDir: string

  beforeEach(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), 'mutiny-vqc-cli-'))
  })

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true })
  })

  it('evaluates the committed Showcase fixture by default (exit 0 warn) and fails strictly with --fail-on-unknown (exit 1)', async () => {
    expect(existsSync(DEFAULT_SHOWCASE_COVERAGE_FIXTURE)).toBe(true)

    const defaultRun = await runVisualQcCoverageCli([])
    expect(defaultRun.exitCode).toBe(0)
    expect(defaultRun.stderr).toBe('')
    expect(defaultRun.stdout).toContain(
      'Visual QC coverage: 1 of 4 top-level regions fully checked (3 partly seen)',
    )
    expect(defaultRun.stdout).toContain('[partly_seen] Browser panel (panel) — Browser: 305 rows, 24 seen')
    expect(defaultRun.stdout).toContain('[partly_seen] Sheet canvas (sheet) — subtree not walked')
    expect(defaultRun.stdout).toContain('[seen]        Properties panel (panel)')
    expect(defaultRun.stdout).toContain('[unknown] no unnamed controls')

    const strictRun = await runVisualQcCoverageCli(['--fail-on-unknown'])
    expect(strictRun.exitCode).toBe(1)
    expect(strictRun.stderr).toBe('')
    expect(strictRun.stdout).toContain('[unknown] no unnamed controls')
  })

  it('reads a saved snapshot, writes report.json via --write-report with coverage beside findings, and prints the summary', async () => {
    const snapshot: VisualQcRunSnapshot = {
      schemaVersion: 1,
      url: 'http://127.0.0.1:3497/m/showcase-demo',
      target: 'showcase-demo',
      expectedThemes: ['light', 'dark'],
      expectedWidthsPx: [1440],
      captures: [
        { id: 'c1', theme: 'light', viewportWidthPx: 1440, viewportHeightPx: 900, capturedAtMs: 1000 },
        { id: 'c2', theme: 'dark', viewportWidthPx: 1440, viewportHeightPx: 900, capturedAtMs: 2000 },
      ],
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
          id: 'dialog',
          label: 'Export dialog',
          kind: 'dialog',
          openedAfterCapture: true,
        },
      ],
      requestedChecks: [
        { id: 'contrast-1024', label: 'contrast', requiresScreenshot: true, viewportWidthPx: 1024 },
        { id: 'unnamed-controls', label: 'no unnamed controls', kind: 'absence' },
      ],
      findings: [],
    }

    const inputPath = path.join(workDir, 'snapshot.json')
    const outPath = path.join(workDir, 'out', 'report.json')
    await writeFile(inputPath, JSON.stringify(snapshot, null, 2), 'utf8')

    const result = await runVisualQcCoverageCli([inputPath, '--write-report', outPath])
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain(
      'Visual QC coverage: 2 of 5 top-level regions fully checked (2 partly seen, 1 not seen); 1 check not run',
    )
    expect(result.stdout).toContain('contrast not checked: no screenshot at 1024 px')

    const savedRaw: unknown = JSON.parse(await readFile(outPath, 'utf8'))
    const parsed = visualQcReportSchema.safeParse(savedRaw)
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.findings).toEqual([])
      expect(parsed.data.coverage.summary.seen).toBe(2)
      expect(parsed.data.coverage.summary.partlySeen).toBe(2)
      expect(parsed.data.coverage.summary.notSeen).toBe(1)
      expect(parsed.data.absenceChecks?.[0]?.outcome).toBe('unknown')
    }
  })

  it('supports --json output mode and exits 0 under --fail-on-unknown when coverage is 100% clean', async () => {
    const inputPath = path.join(workDir, 'clean.json')
    await writeFile(
      inputPath,
      JSON.stringify({
        captures: [{ id: 'c1', theme: 'light', viewportWidthPx: 1440 }],
        regions: [{ id: 'ribbon', label: 'Ribbon', kind: 'ribbon', captured: true }],
        requestedChecks: [{ id: 'unnamed-controls', label: 'no unnamed controls', kind: 'absence' }],
        findings: [],
      }),
      'utf8',
    )

    const result = await runVisualQcCoverageCli([inputPath, '--json', '--fail-on-unknown'])
    expect(result.exitCode).toBe(0)
    const parsed = visualQcReportSchema.safeParse(JSON.parse(result.stdout) as unknown)
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.coverage.summary.line).toBe('1 of 1 top-level region fully checked')
      expect(parsed.data.absenceChecks?.[0]?.outcome).toBe('pass')
    }
  })

  it('exits 1 when findings are present even without --fail-on-unknown', async () => {
    const inputPath = path.join(workDir, 'with-findings.json')
    await writeFile(
      inputPath,
      JSON.stringify({
        captures: [{ id: 'c1', theme: 'light', viewportWidthPx: 1440 }],
        regions: [{ id: 'ribbon', label: 'Ribbon', kind: 'ribbon', captured: true }],
        requestedChecks: [{ id: 'unnamed-controls', label: 'no unnamed controls', kind: 'absence' }],
        findings: [
          {
            checkId: 'unnamed-controls',
            regionId: 'ribbon',
            severity: 'error',
            message: 'Toolbar icon missing accessible label',
          },
        ],
      }),
      'utf8',
    )

    const result = await runVisualQcCoverageCli([inputPath])
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('Findings (1):')
    expect(result.stdout).toContain('Toolbar icon missing accessible label')
    expect(result.stdout).toContain('[fail]    no unnamed controls')
  })

  it('exits 2 on missing files, invalid JSON, and malformed snapshots without writing an output file', async () => {
    const outPath = path.join(workDir, 'report.json')

    const missing = await runVisualQcCoverageCli([path.join(workDir, 'missing.json'), '--write-report', outPath])
    expect(missing.exitCode).toBe(2)
    expect(missing.stderr).toContain('Could not read snapshot')
    expect(existsSync(outPath)).toBe(false)

    const badJsonPath = path.join(workDir, 'broken.json')
    await writeFile(badJsonPath, '{not json', 'utf8')

    const badJson = await runVisualQcCoverageCli([badJsonPath, '--out', outPath])
    expect(badJson.exitCode).toBe(2)
    expect(badJson.stderr).toContain('not valid JSON')
    expect(existsSync(outPath)).toBe(false)

    const badSchemaPath = path.join(workDir, 'schema-err.json')
    await writeFile(badSchemaPath, JSON.stringify({ captures: 'wrong' }), 'utf8')

    const badSchema = await runVisualQcCoverageCli([badSchemaPath, '--out', outPath])
    expect(badSchema.exitCode).toBe(2)
    expect(badSchema.stderr).toContain('Invalid')
    expect(existsSync(outPath)).toBe(false)
  })

  it('parses CLI arguments including defaults, --write-report, --out, --fail-on-unknown, and usage errors', () => {
    expect(parseVisualQcCoverageCliArgs([])).toEqual({
      ok: true,
      options: {
        inputPath: DEFAULT_SHOWCASE_COVERAGE_FIXTURE,
        jsonOnly: false,
        failOnUnknown: false,
      },
    })
    expect(parseVisualQcCoverageCliArgs(['--unknown'])).toMatchObject({ ok: false })
    expect(parseVisualQcCoverageCliArgs(['snap.json', '--write-report'])).toMatchObject({ ok: false })
    expect(parseVisualQcCoverageCliArgs(['snap.json', '--out'])).toMatchObject({ ok: false })
    expect(
      parseVisualQcCoverageCliArgs(['snap.json', '--write-report=out.json', '--json', '--fail-on-unknown']),
    ).toEqual({
      ok: true,
      options: { inputPath: 'snap.json', outPath: 'out.json', jsonOnly: true, failOnUnknown: true },
    })
  })
})
