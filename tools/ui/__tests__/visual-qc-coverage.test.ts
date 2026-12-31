/** @jest-environment node */
// @mutinybim-bare-kernel
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { visualQcReportSchema, type VisualQcRunSnapshot } from '@permitzip/bim-editor/editor/qc/visual-qc-coverage'
import { parseVisualQcCoverageCliArgs, runVisualQcCoverageCli } from '../visual-qc-coverage'

describe('tools/ui/visual-qc-coverage CLI', () => {
  let workDir: string

  beforeEach(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), 'mutiny-vqc-cli-'))
  })

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true })
  })

  it('reads a saved snapshot, writes report.json with coverage beside findings, and prints the summary', async () => {
    const snapshot: VisualQcRunSnapshot = {
      schemaVersion: 1,
      url: 'http://127.0.0.1:3356/m/showcase-demo',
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

    const result = await runVisualQcCoverageCli([inputPath, '--out', outPath])
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain(
      'Visual QC coverage: 2 of 5 regions fully checked (2 partly seen, 1 not seen); 1 check not run',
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

  it('supports --json output mode without writing a file', async () => {
    const inputPath = path.join(workDir, 'clean.json')
    await writeFile(
      inputPath,
      JSON.stringify({
        captures: [{ id: 'c1', theme: 'light', viewportWidthPx: 1440 }],
        regions: [{ id: 'ribbon', label: 'Ribbon', kind: 'ribbon', captured: true }],
      }),
      'utf8',
    )

    const result = await runVisualQcCoverageCli([inputPath, '--json'])
    expect(result.exitCode).toBe(0)
    const parsed = visualQcReportSchema.safeParse(JSON.parse(result.stdout) as unknown)
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.coverage.summary.line).toBe('1 of 1 region fully checked')
    }
  })

  it('rejects invalid JSON and malformed snapshots without writing an output file', async () => {
    const badJsonPath = path.join(workDir, 'broken.json')
    const outPath = path.join(workDir, 'report.json')
    await writeFile(badJsonPath, '{not json', 'utf8')

    const badJson = await runVisualQcCoverageCli([badJsonPath, '--out', outPath])
    expect(badJson.exitCode).toBe(1)
    expect(badJson.stderr).toContain('not valid JSON')
    expect(existsSync(outPath)).toBe(false)

    const badSchemaPath = path.join(workDir, 'schema-err.json')
    await writeFile(badSchemaPath, JSON.stringify({ captures: 'wrong' }), 'utf8')

    const badSchema = await runVisualQcCoverageCli([badSchemaPath, '--out', outPath])
    expect(badSchema.exitCode).toBe(1)
    expect(badSchema.stderr).toContain('Invalid')
    expect(existsSync(outPath)).toBe(false)
  })

  it('parses CLI arguments and reports usage errors clearly', () => {
    expect(parseVisualQcCoverageCliArgs([])).toMatchObject({ ok: false })
    expect(parseVisualQcCoverageCliArgs(['--unknown'])).toMatchObject({ ok: false })
    expect(parseVisualQcCoverageCliArgs(['snap.json', '--out'])).toMatchObject({ ok: false })
    expect(parseVisualQcCoverageCliArgs(['snap.json', '--out=out.json', '--json'])).toEqual({
      ok: true,
      options: { inputPath: 'snap.json', outPath: 'out.json', jsonOnly: true },
    })
  })
})
