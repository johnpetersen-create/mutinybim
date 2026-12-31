/**
 * Read-only Visual QC coverage report CLI.
 *
 * Reads a saved QC run snapshot JSON, validates it at the boundary, computes
 * the `coverage` section beside `findings`, optionally writes `report.json`,
 * and prints the plain-text coverage summary. Makes zero model calls and
 * modifies no model state.
 *
 * Usage:
 *   node --import tsx tools/ui/visual-qc-coverage.ts <snapshot.json> [--out <report.json>] [--json]
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildVisualQcReport,
  formatVisualQcCoverageSummary,
  parseVisualQcSnapshot,
  type VisualQcReport,
} from '@permitzip/bim-editor/editor/qc/visual-qc-coverage'

export interface VisualQcCoverageCliOptions {
  readonly inputPath: string
  readonly outPath?: string
  readonly jsonOnly: boolean
}

export interface VisualQcCoverageCliResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly report?: VisualQcReport
}

const USAGE =
  'Usage: node --import tsx tools/ui/visual-qc-coverage.ts <snapshot.json> [--out <report.json>] [--json]'

export function parseVisualQcCoverageCliArgs(
  argv: readonly string[],
): { readonly ok: true; readonly options: VisualQcCoverageCliOptions } | { readonly ok: false; readonly error: string } {
  let inputPath: string | undefined
  let outPath: string | undefined
  let jsonOnly = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === undefined) continue
    if (arg === '--json') {
      jsonOnly = true
    } else if (arg === '--out' || arg === '-o') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) {
        return { ok: false, error: `Missing file path after ${arg}.\n${USAGE}` }
      }
      outPath = next
      i += 1
    } else if (arg.startsWith('--out=')) {
      const value = arg.slice('--out='.length)
      if (!value) {
        return { ok: false, error: `Missing file path in ${arg}.\n${USAGE}` }
      }
      outPath = value
    } else if (arg === '--help' || arg === '-h') {
      return { ok: false, error: USAGE }
    } else if (arg.startsWith('-')) {
      return { ok: false, error: `Unknown option: ${arg}\n${USAGE}` }
    } else if (inputPath === undefined) {
      inputPath = arg
    } else {
      return { ok: false, error: `Unexpected extra argument: ${arg}\n${USAGE}` }
    }
  }

  if (!inputPath) {
    return { ok: false, error: `Missing snapshot path.\n${USAGE}` }
  }

  return {
    ok: true,
    options: {
      inputPath,
      ...(outPath !== undefined ? { outPath } : {}),
      jsonOnly,
    },
  }
}

export async function runVisualQcCoverageCli(argv: readonly string[]): Promise<VisualQcCoverageCliResult> {
  const parsedArgs = parseVisualQcCoverageCliArgs(argv)
  if (!parsedArgs.ok) {
    return {
      exitCode: parsedArgs.error === USAGE ? 0 : 2,
      stdout: parsedArgs.error === USAGE ? `${USAGE}\n` : '',
      stderr: parsedArgs.error === USAGE ? '' : `${parsedArgs.error}\n`,
    }
  }

  const { inputPath, outPath, jsonOnly } = parsedArgs.options
  let rawText: string
  try {
    rawText = await readFile(inputPath, 'utf8')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      exitCode: 1,
      stdout: '',
      stderr: `Could not read snapshot "${inputPath}": ${message}\n`,
    }
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawText) as unknown
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      exitCode: 1,
      stdout: '',
      stderr: `Snapshot "${inputPath}" is not valid JSON: ${message}\n`,
    }
  }

  const validated = parseVisualQcSnapshot(parsedJson, inputPath)
  if (!validated.ok) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: `${validated.error}\n`,
    }
  }

  const report = buildVisualQcReport(validated.snapshot)
  const serializedReport = `${JSON.stringify(report, null, 2)}\n`

  if (outPath !== undefined) {
    await mkdir(path.dirname(path.resolve(outPath)), { recursive: true })
    await writeFile(outPath, serializedReport, 'utf8')
  }

  const summaryText = `${formatVisualQcCoverageSummary(report)}\n`
  return {
    exitCode: 0,
    stdout: jsonOnly ? serializedReport : summaryText,
    stderr: '',
    report,
  }
}

const isDirectRun =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  runVisualQcCoverageCli(process.argv.slice(2))
    .then((result) => {
      if (result.stdout) process.stdout.write(result.stdout)
      if (result.stderr) process.stderr.write(result.stderr)
      process.exitCode = result.exitCode
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)
      process.stderr.write(`Visual QC coverage failed: ${message}\n`)
      process.exitCode = 1
    })
}
