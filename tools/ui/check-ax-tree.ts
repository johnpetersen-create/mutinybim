import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  checkAccessibilityTree,
  formatAxTreeCheckReport,
  parseAccessibilityTree,
  type AxTreeCheckReport,
} from '@permitzip/bim-editor/editor/accessibility/ax-tree-checker'

export interface AxTreeCliIo {
  readonly stdout?: (line: string) => void
  readonly stderr?: (line: string) => void
}

const USAGE =
  'Usage: node --import tsx tools/ui/check-ax-tree.ts <file.json> [more.json ...] [--screen <name>] [--json]'

function inferScreenName(filePath: string): string {
  const base = path.basename(filePath)
  return base.replace(/\.axtree\.json$/i, '').replace(/\.json$/i, '') || base
}

/**
 * Offline CLI runner for saved CDP `Accessibility.getFullAXTree` JSON snapshots.
 *
 * Exit codes:
 * - `0`: every tree parsed cleanly and is agent-ready (0 error findings; warnings allowed)
 * - `1`: at least one tree reported error findings (not agent-ready)
 * - `2`: invalid CLI usage, unreadable file, invalid JSON, or schema violation
 */
export function runAxTreeCheck(args: readonly string[], io?: AxTreeCliIo): number {
  const stdout = io?.stdout ?? ((line: string) => console.log(line))
  const stderr = io?.stderr ?? ((line: string) => console.error(line))

  const files: string[] = []
  let screenOverride: string | undefined
  let jsonOutput = false

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === undefined) continue
    if (arg === '--help' || arg === '-h') {
      stdout(USAGE)
      return 0
    }
    if (arg === '--json') {
      jsonOutput = true
      continue
    }
    if (arg === '--screen') {
      const next = args[i + 1]
      if (!next || next.startsWith('-')) {
        stderr('Error: --screen requires a non-empty screen name.')
        stderr(USAGE)
        return 2
      }
      screenOverride = next
      i += 1
      continue
    }
    if (arg.startsWith('--screen=')) {
      const value = arg.slice('--screen='.length).trim()
      if (!value) {
        stderr('Error: --screen requires a non-empty screen name.')
        stderr(USAGE)
        return 2
      }
      screenOverride = value
      continue
    }
    if (arg.startsWith('-')) {
      stderr(`Error: unknown option "${arg}".`)
      stderr(USAGE)
      return 2
    }
    files.push(arg)
  }

  if (files.length === 0) {
    stderr('Error: provide at least one saved accessibility tree JSON file.')
    stderr(USAGE)
    return 2
  }

  const reports: AxTreeCheckReport[] = []
  let exitCode = 0

  for (const filePath of files) {
    let text: string
    try {
      text = readFileSync(filePath, 'utf8')
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      stderr(`Error: could not read "${filePath}": ${detail}`)
      exitCode = 2
      continue
    }

    let raw: unknown
    try {
      raw = JSON.parse(text) as unknown
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      stderr(`Error: invalid JSON in "${filePath}": ${detail}`)
      exitCode = 2
      continue
    }

    const parsed = parseAccessibilityTree(raw, filePath)
    if (!parsed.ok) {
      stderr(`Error: ${parsed.error}`)
      exitCode = 2
      continue
    }

    const screen = screenOverride ?? parsed.tree.screen ?? inferScreenName(filePath)
    const report = checkAccessibilityTree(parsed.tree, { screen })
    reports.push(report)
    if (!report.agentReady && exitCode === 0) {
      exitCode = 1
    }
  }

  if (jsonOutput) {
    if (reports.length === 1 && reports[0] !== undefined && exitCode !== 2) {
      stdout(JSON.stringify(reports[0], null, 2))
    } else if (reports.length > 0) {
      stdout(JSON.stringify({ reports }, null, 2))
    }
  } else {
    for (const report of reports) {
      stdout(formatAxTreeCheckReport(report))
    }
  }

  return exitCode
}

const isMain =
  typeof process !== 'undefined' &&
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  process.exitCode = runAxTreeCheck(process.argv.slice(2))
}
