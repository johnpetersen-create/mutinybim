import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  evaluateAgentReadiness,
  formatAgentReadinessResult,
  parseAccessibilityTree,
  type AgentReadinessResult,
} from '@permitzip/bim-editor/editor/accessibility/ax-tree-checker'

export interface AxTreeCliIo {
  readonly stdout?: (line: string) => void
  readonly stderr?: (line: string) => void
}

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))

/** Default directory containing committed Showcase `.axtree.json` fixtures. */
export const DEFAULT_AX_TREE_FIXTURES_DIR = path.resolve(
  THIS_DIR,
  '../../packages/bim-editor/__tests__/fixtures',
)

const USAGE =
  'Usage: node --import tsx tools/ui/check-ax-tree.ts [file-or-dir.json ...] [--screen <name>] [--strict] [--json]'

function inferScreenName(filePath: string): string {
  const base = path.basename(filePath)
  return base.replace(/\.axtree\.json$/i, '').replace(/\.json$/i, '') || base
}

function discoverFixturesInDirectory(dirPath: string): string[] {
  const entries = readdirSync(dirPath)
    .filter((entry) => entry.endsWith('.axtree.json'))
    .sort((a, b) => a.localeCompare(b))
  return entries.map((entry) => path.join(dirPath, entry))
}

function formatJsonReport(result: AgentReadinessResult) {
  return {
    screen: result.screen,
    status: result.status,
    agentReady: result.agentReady,
    strict: result.strict,
    reasons: result.reasons,
    totalNodes: result.report.totalNodes,
    actionableNodes: result.report.actionableNodes,
    errorCount: result.report.errorCount,
    warningCount: result.report.warningCount,
    findings: result.findings,
    errors: result.errors,
    warnings: result.warnings,
  }
}

/**
 * Offline CLI runner for saved CDP `Accessibility.getFullAXTree` JSON snapshots.
 *
 * Accepts zero or more file or directory paths:
 * - No path arguments: checks all `*.axtree.json` fixtures in
 *   `packages/bim-editor/__tests__/fixtures`.
 * - Directory argument: checks all `*.axtree.json` files inside it (sorted).
 *
 * Exit codes:
 * - `0`: every tree parsed cleanly and is `agent_ready`
 * - `1`: at least one tree requires fallback (`fallback_required`)
 * - `2`: invalid CLI usage, unreadable file/directory, invalid JSON, or schema violation
 */
export function runAxTreeCheck(args: readonly string[], io?: AxTreeCliIo): number {
  const stdout = io?.stdout ?? ((line: string) => console.log(line))
  const stderr = io?.stderr ?? ((line: string) => console.error(line))

  const targets: string[] = []
  let screenOverride: string | undefined
  let jsonOutput = false
  let strict = false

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
    if (arg === '--strict') {
      strict = true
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
    targets.push(arg)
  }

  const effectiveTargets = targets.length > 0 ? targets : [DEFAULT_AX_TREE_FIXTURES_DIR]
  const files: string[] = []
  let exitCode = 0

  for (const target of effectiveTargets) {
    let stats
    try {
      stats = statSync(target)
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      stderr(`Error: could not read "${target}": ${detail}`)
      exitCode = 2
      continue
    }

    if (stats.isDirectory()) {
      let discovered: string[]
      try {
        discovered = discoverFixturesInDirectory(target)
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        stderr(`Error: could not list directory "${target}": ${detail}`)
        exitCode = 2
        continue
      }
      if (discovered.length === 0) {
        stderr(`Error: no *.axtree.json files found in "${target}".`)
        exitCode = 2
        continue
      }
      files.push(...discovered)
    } else {
      files.push(target)
    }
  }

  const results: AgentReadinessResult[] = []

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
    const readiness = evaluateAgentReadiness(parsed.tree, { screen, strict })
    results.push(readiness)
    if (readiness.status !== 'agent_ready' && exitCode === 0) {
      exitCode = 1
    }
  }

  if (jsonOutput) {
    if (results.length === 1 && results[0] !== undefined && exitCode !== 2) {
      stdout(JSON.stringify(formatJsonReport(results[0]), null, 2))
    } else if (results.length > 0) {
      stdout(JSON.stringify({ reports: results.map(formatJsonReport) }, null, 2))
    }
  } else {
    for (const result of results) {
      stdout(formatAgentReadinessResult(result))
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
