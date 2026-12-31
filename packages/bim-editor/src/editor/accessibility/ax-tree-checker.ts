import { z } from 'zod'

/**
 * Offline accessibility tree checker for saved Chrome DevTools Protocol
 * (`Accessibility.getFullAXTree`) snapshots.
 *
 * Pure, read-only, deterministic: validates external JSON at the boundary with
 * Zod, inspects actionable controls, and reports actionable findings plus an
 * `agentReady` summary so both CI tests and computer-use drivers share the
 * exact same rules.
 */

export interface AxValue {
  readonly type?: string
  readonly value?: string | number | boolean | null
}

export interface AxProperty {
  readonly name: string
  readonly value: AxValue
}

export interface AxNode {
  readonly nodeId: string
  readonly ignored?: boolean
  readonly role?: AxValue
  readonly name?: AxValue
  readonly description?: AxValue
  readonly value?: AxValue
  readonly properties?: readonly AxProperty[]
  readonly parentId?: string
  readonly childIds?: readonly string[]
  readonly backendDOMNodeId?: number
  readonly frameId?: string
}

export interface AxTreeSnapshot {
  readonly nodes: readonly AxNode[]
  readonly screen?: string
  readonly capturedFrom?: string
  readonly truncated?: boolean
}

export const axValueSchema: z.ZodType<AxValue> = z.looseObject({
  type: z.string().optional(),
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
})

export const axPropertySchema: z.ZodType<AxProperty> = z.looseObject({
  name: z.string().min(1),
  value: axValueSchema,
})

export const axNodeSchema: z.ZodType<AxNode> = z.looseObject({
  nodeId: z.string().min(1),
  ignored: z.boolean().optional(),
  role: axValueSchema.optional(),
  name: axValueSchema.optional(),
  description: axValueSchema.optional(),
  value: axValueSchema.optional(),
  properties: z.array(axPropertySchema).optional(),
  parentId: z.string().min(1).optional(),
  childIds: z.array(z.string().min(1)).optional(),
  backendDOMNodeId: z.number().int().optional(),
  frameId: z.string().optional(),
})

export const axTreeSnapshotSchema: z.ZodType<AxTreeSnapshot> = z.looseObject({
  nodes: z.array(axNodeSchema),
  screen: z.string().min(1).optional(),
  capturedFrom: z.string().min(1).optional(),
  truncated: z.boolean().optional(),
})

export type ParseAxTreeResult =
  | { readonly ok: true; readonly tree: AxTreeSnapshot }
  | { readonly ok: false; readonly error: string }

/** Validate an untrusted JSON value against the CDP `Accessibility.getFullAXTree` boundary schema. */
export function parseAccessibilityTree(raw: unknown, sourceLabel?: string): ParseAxTreeResult {
  const parsed = axTreeSnapshotSchema.safeParse(raw)
  if (parsed.success) {
    return { ok: true, tree: parsed.data }
  }
  const issues = parsed.error.issues
    .slice(0, 5)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '(root)'
      return `${path}: ${issue.message}`
    })
    .join('; ')
  const prefix = sourceLabel ? `Invalid accessibility tree in ${sourceLabel}` : 'Invalid accessibility tree'
  return { ok: false, error: `${prefix}: ${issues}` }
}

/** Lowercased ARIA/AX roles treated as actionable interactive controls. */
export const ACTIONABLE_AX_ROLES: ReadonlySet<string> = new Set<string>([
  'button',
  'link',
  'menuitem',
  'tab',
  'checkbox',
  'radio',
  'switch',
  'combobox',
  'textbox',
  'spinbutton',
  'slider',
  'searchbox',
  'option',
  'menuitemcheckbox',
  'menuitemradio',
  'treeitem',
  'togglebutton',
])

/** Lowercased roles that intrinsically represent toggleable state controls. */
export const INTRINSIC_TOGGLE_AX_ROLES: ReadonlySet<string> = new Set<string>([
  'switch',
  'checkbox',
  'menuitemcheckbox',
  'menuitemradio',
  'togglebutton',
])

export type AxFindingSeverity = 'error' | 'warning'

export type AxFindingCode =
  | 'empty-tree'
  | 'truncated-tree'
  | 'unnamed-actionable'
  | 'duplicate-sibling-name'
  | 'toggle-missing-state'

export interface AxFinding {
  readonly severity: AxFindingSeverity
  readonly code: AxFindingCode
  readonly screen: string
  readonly role: string
  readonly nodeId: string
  readonly name?: string
  readonly nearestNamedAncestor: string | null
  readonly message: string
}

export interface CheckAccessibilityTreeOptions {
  /** Human-readable screen identifier attached to every finding (defaults to `tree.screen ?? 'unknown-screen'`). */
  readonly screen?: string
}

export interface AxTreeCheckReport {
  readonly screen: string
  readonly agentReady: boolean
  readonly totalNodes: number
  readonly actionableNodes: number
  readonly errorCount: number
  readonly warningCount: number
  readonly findings: readonly AxFinding[]
  readonly errors: readonly AxFinding[]
  readonly warnings: readonly AxFinding[]
}

export type AgentReadinessStatus = 'agent_ready' | 'fallback_required'

export interface EvaluateAgentReadinessOptions extends CheckAccessibilityTreeOptions {
  /**
   * When true, advisory warnings (`duplicate-sibling-name`, `toggle-missing-state`)
   * also require fallback in addition to error findings. Defaults to `false`.
   */
  readonly strict?: boolean
}

export interface AgentReadinessResult {
  readonly status: AgentReadinessStatus
  readonly agentReady: boolean
  readonly strict: boolean
  readonly screen: string
  /** Deduplicated finding codes that caused `fallback_required` (empty when `agent_ready`). */
  readonly reasons: readonly AxFindingCode[]
  readonly findings: readonly AxFinding[]
  readonly errors: readonly AxFinding[]
  readonly warnings: readonly AxFinding[]
  readonly report: AxTreeCheckReport
}

function readStringValue(axValue: AxValue | undefined): string | null {
  if (!axValue || axValue.value === undefined || axValue.value === null) return null
  if (typeof axValue.value === 'string') {
    const trimmed = axValue.value.trim()
    return trimmed.length > 0 ? trimmed : null
  }
  if (typeof axValue.value === 'number' || typeof axValue.value === 'boolean') {
    return String(axValue.value)
  }
  return null
}

function readRole(node: AxNode): string {
  return readStringValue(node.role) ?? 'unknown'
}

function findProperty(node: AxNode, names: ReadonlySet<string>): AxProperty | undefined {
  if (!node.properties) return undefined
  for (const prop of node.properties) {
    if (names.has(prop.name.toLowerCase())) {
      return prop
    }
  }
  return undefined
}

function isTruthyProperty(prop: AxProperty | undefined): boolean {
  if (!prop) return false
  const val = prop.value.value
  if (val === true) return true
  if (typeof val === 'string') {
    return val.trim().toLowerCase() === 'true'
  }
  return false
}

const DISABLED_OR_HIDDEN_PROPS: ReadonlySet<string> = new Set<string>([
  'disabled',
  'hidden',
  'hiddenroot',
])

const HIDDEN_PROPS: ReadonlySet<string> = new Set<string>(['hidden', 'hiddenroot'])
const STATE_PROPS: ReadonlySet<string> = new Set<string>(['checked', 'pressed', 'aria-checked', 'aria-pressed'])
const TOGGLE_HINT_PROPS: ReadonlySet<string> = new Set<string>(['pressed', 'aria-pressed', 'toggle', 'toggleable'])
const ROLE_DESCRIPTION_PROPS: ReadonlySet<string> = new Set<string>(['roledescription', 'aria-roledescription'])

function hasValidToggleState(node: AxNode): boolean {
  if (!node.properties) return false
  for (const prop of node.properties) {
    if (!STATE_PROPS.has(prop.name.toLowerCase())) continue
    const val = prop.value.value
    if (typeof val === 'boolean') return true
    if (typeof val === 'string') {
      const normalized = val.trim().toLowerCase()
      if (normalized === 'true' || normalized === 'false' || normalized === 'mixed') {
        return true
      }
    }
  }
  return false
}

function isToggleControl(node: AxNode, normalizedRole: string): boolean {
  if (INTRINSIC_TOGGLE_AX_ROLES.has(normalizedRole)) {
    return true
  }
  if (normalizedRole !== 'button') {
    return false
  }
  if (findProperty(node, TOGGLE_HINT_PROPS) !== undefined) {
    const toggleProp = findProperty(node, new Set<string>(['toggle', 'toggleable']))
    if (toggleProp && !isTruthyProperty(toggleProp)) {
      return findProperty(node, new Set<string>(['pressed', 'aria-pressed'])) !== undefined
    }
    return true
  }
  const roleDescription = readStringValue(findProperty(node, ROLE_DESCRIPTION_PROPS)?.value)
  if (roleDescription && /\btoggle\b/i.test(roleDescription)) {
    return true
  }
  return false
}

function isNodeDisabledOrHidden(
  node: AxNode,
  nodesById: ReadonlyMap<string, AxNode>,
  parentByChild: ReadonlyMap<string, string>,
): boolean {
  if (node.properties) {
    for (const prop of node.properties) {
      if (DISABLED_OR_HIDDEN_PROPS.has(prop.name.toLowerCase()) && isTruthyProperty(prop)) {
        return true
      }
    }
  }
  // Check whether any ancestor explicitly marks the subtree hidden.
  const visited = new Set<string>([node.nodeId])
  let currentId = parentByChild.get(node.nodeId)
  while (currentId !== undefined && !visited.has(currentId)) {
    visited.add(currentId)
    const ancestor = nodesById.get(currentId)
    if (!ancestor) break
    if (findProperty(ancestor, HIDDEN_PROPS) && isTruthyProperty(findProperty(ancestor, HIDDEN_PROPS))) {
      return true
    }
    currentId = parentByChild.get(currentId)
  }
  return false
}

function findNearestNamedAncestor(
  nodeId: string,
  nodesById: ReadonlyMap<string, AxNode>,
  parentByChild: ReadonlyMap<string, string>,
): string | null {
  const visited = new Set<string>([nodeId])
  let currentId = parentByChild.get(nodeId)
  while (currentId !== undefined && !visited.has(currentId)) {
    visited.add(currentId)
    const ancestor = nodesById.get(currentId)
    if (!ancestor) break
    if (!ancestor.ignored) {
      const ancestorName = readStringValue(ancestor.name)
      if (ancestorName !== null) {
        return `${readRole(ancestor)} "${ancestorName}"`
      }
    }
    currentId = parentByChild.get(currentId)
  }
  return null
}

function normalizeNameForComparison(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Inspect a schema-validated CDP accessibility tree offline and return
 * actionable error/warning findings plus an `agentReady` summary.
 */
export function checkAccessibilityTree(
  tree: AxTreeSnapshot,
  options?: CheckAccessibilityTreeOptions,
): AxTreeCheckReport {
  const screen = options?.screen?.trim() || tree.screen?.trim() || 'unknown-screen'
  const findings: AxFinding[] = []

  const nodesById = new Map<string, AxNode>()
  const parentByChild = new Map<string, string>()

  for (const node of tree.nodes) {
    nodesById.set(node.nodeId, node)
  }

  for (const node of tree.nodes) {
    if (node.parentId !== undefined) {
      parentByChild.set(node.nodeId, node.parentId)
    }
  }
  for (const node of tree.nodes) {
    if (!node.childIds) continue
    for (const childId of node.childIds) {
      if (!parentByChild.has(childId)) {
        parentByChild.set(childId, node.nodeId)
      }
    }
  }

  const totalNodes = tree.nodes.length
  const nonIgnoredNodes = tree.nodes.filter((node) => !node.ignored)

  // 1. Empty tree (zero nodes or all nodes ignored)
  if (totalNodes === 0 || nonIgnoredNodes.length === 0) {
    const firstNode = tree.nodes[0]
    findings.push({
      severity: 'error',
      code: 'empty-tree',
      screen,
      role: firstNode ? readRole(firstNode) : 'RootWebArea',
      nodeId: firstNode ? firstNode.nodeId : 'root',
      nearestNamedAncestor: null,
      message:
        totalNodes === 0
          ? `Accessibility tree for "${screen}" is empty (0 nodes).`
          : `Accessibility tree for "${screen}" has no non-ignored nodes (${totalNodes} ignored).`,
    })
  }

  // 2. Truncated or cut-short tree (explicit `truncated: true` or dangling `childIds`)
  if (tree.truncated === true) {
    const firstNode = nonIgnoredNodes[0] ?? tree.nodes[0]
    findings.push({
      severity: 'error',
      code: 'truncated-tree',
      screen,
      role: firstNode ? readRole(firstNode) : 'RootWebArea',
      nodeId: firstNode ? firstNode.nodeId : 'root',
      nearestNamedAncestor: null,
      message: `Accessibility tree for "${screen}" is marked truncated and cannot be trusted as complete.`,
    })
  }

  for (const node of tree.nodes) {
    if (!node.childIds || node.childIds.length === 0) continue
    const missingChildren = node.childIds.filter((childId) => !nodesById.has(childId))
    if (missingChildren.length > 0) {
      const role = readRole(node)
      const name = readStringValue(node.name) ?? undefined
      const nearestNamedAncestor = findNearestNamedAncestor(node.nodeId, nodesById, parentByChild)
      const missingSummary = missingChildren.slice(0, 5).join(', ')
      const extraCount = missingChildren.length > 5 ? ` (+${missingChildren.length - 5} more)` : ''
      findings.push({
        severity: 'error',
        code: 'truncated-tree',
        screen,
        role,
        nodeId: node.nodeId,
        ...(name !== undefined ? { name } : {}),
        nearestNamedAncestor,
        message: `Accessibility tree for "${screen}" is cut short at ${role}${name ? ` "${name}"` : ''} (node ${node.nodeId}): missing child node(s) ${missingSummary}${extraCount}.`,
      })
    }
  }

  // 3, 4, 5. Actionable node naming, duplicate sibling names, and toggle state checks
  let actionableNodes = 0
  const siblingGroups = new Map<
    string,
    Array<{
      readonly node: AxNode
      readonly role: string
      readonly name: string
      readonly nearestNamedAncestor: string | null
    }>
  >()

  for (const node of nonIgnoredNodes) {
    const role = readRole(node)
    const normalizedRole = role.toLowerCase()
    if (!ACTIONABLE_AX_ROLES.has(normalizedRole)) continue
    if (isNodeDisabledOrHidden(node, nodesById, parentByChild)) continue

    actionableNodes += 1
    const name = readStringValue(node.name)
    const nearestNamedAncestor = findNearestNamedAncestor(node.nodeId, nodesById, parentByChild)

    if (name === null) {
      findings.push({
        severity: 'error',
        code: 'unnamed-actionable',
        screen,
        role,
        nodeId: node.nodeId,
        nearestNamedAncestor,
        message: `Actionable ${role} (node ${node.nodeId}) on "${screen}" has no accessible name (nearest named ancestor: ${nearestNamedAncestor ?? 'none'}).`,
      })
    } else {
      const parentKey = parentByChild.get(node.nodeId) ?? '__root__'
      const groupKey = `${parentKey}\u0000${normalizedRole}\u0000${normalizeNameForComparison(name)}`
      const existing = siblingGroups.get(groupKey)
      const entry = { node, role, name, nearestNamedAncestor }
      if (existing) {
        existing.push(entry)
      } else {
        siblingGroups.set(groupKey, [entry])
      }
    }

    if (isToggleControl(node, normalizedRole) && !hasValidToggleState(node)) {
      findings.push({
        severity: 'warning',
        code: 'toggle-missing-state',
        screen,
        role,
        nodeId: node.nodeId,
        ...(name !== null ? { name } : {}),
        nearestNamedAncestor,
        message: `Toggleable ${role}${name ? ` "${name}"` : ''} (node ${node.nodeId}) on "${screen}" is missing a checked/pressed state property (nearest named ancestor: ${nearestNamedAncestor ?? 'none'}).`,
      })
    }
  }

  for (const group of siblingGroups.values()) {
    if (group.length < 2) continue
    const first = group[0]
    if (!first) continue
    for (let i = 1; i < group.length; i += 1) {
      const duplicate = group[i]
      if (!duplicate) continue
      findings.push({
        severity: 'warning',
        code: 'duplicate-sibling-name',
        screen,
        role: duplicate.role,
        nodeId: duplicate.node.nodeId,
        name: duplicate.name,
        nearestNamedAncestor: duplicate.nearestNamedAncestor,
        message: `Duplicate sibling ${duplicate.role} name "${duplicate.name}" on "${screen}" (node ${duplicate.node.nodeId} matches sibling ${first.node.nodeId}; nearest named ancestor: ${duplicate.nearestNamedAncestor ?? 'none'}).`,
      })
    }
  }

  const errors = findings.filter((finding) => finding.severity === 'error')
  const warnings = findings.filter((finding) => finding.severity === 'warning')

  return {
    screen,
    agentReady: errors.length === 0,
    totalNodes,
    actionableNodes,
    errorCount: errors.length,
    warningCount: warnings.length,
    findings,
    errors,
    warnings,
  }
}

/**
 * Derive an agent-readiness decision from an existing `AxTreeCheckReport` using
 * the shared rules.
 *
 * - Default mode (`strict: false`): falls back on any error finding
 *   (`empty-tree`, `truncated-tree`, `unnamed-actionable`); stays `agent_ready`
 *   with advisory warnings (`duplicate-sibling-name`, `toggle-missing-state`).
 * - Strict mode (`strict: true`): falls back on any error or warning finding.
 */
export function agentReadinessFromReport(
  report: AxTreeCheckReport,
  options?: { readonly strict?: boolean },
): AgentReadinessResult {
  const strict = options?.strict === true
  const blocking = strict ? report.findings : report.errors
  const reasons: AxFindingCode[] = []
  const seen = new Set<AxFindingCode>()
  for (const finding of blocking) {
    if (!seen.has(finding.code)) {
      seen.add(finding.code)
      reasons.push(finding.code)
    }
  }
  const agentReady = blocking.length === 0
  return {
    status: agentReady ? 'agent_ready' : 'fallback_required',
    agentReady,
    strict,
    screen: report.screen,
    reasons,
    findings: report.findings,
    errors: report.errors,
    warnings: report.warnings,
    report,
  }
}

/**
 * Shared decision rule read by computer-use agent drivers and offline CI checks
 * to decide whether a screen's accessibility tree is `agent_ready` or requires
 * fallback (`fallback_required`).
 */
export function evaluateAgentReadiness(
  tree: AxTreeSnapshot,
  options?: EvaluateAgentReadinessOptions,
): AgentReadinessResult {
  const report = checkAccessibilityTree(tree, options)
  return agentReadinessFromReport(report, options)
}

/** Format a report as concise human-readable lines for CLI output. */
export function formatAxTreeCheckReport(report: AxTreeCheckReport): string {
  const status = report.agentReady ? 'PASS (agent-ready)' : 'FAIL (not agent-ready)'
  const header = `[${report.screen}] ${status} — ${report.totalNodes} nodes, ${report.actionableNodes} actionable, ${report.errorCount} error(s), ${report.warningCount} warning(s)`
  if (report.findings.length === 0) {
    return header
  }
  const lines = [header]
  for (const finding of report.findings) {
    const label = finding.name ? ` "${finding.name}"` : ''
    const ancestor = finding.nearestNamedAncestor ?? 'none'
    lines.push(
      `  [${finding.severity.toUpperCase()}] ${finding.code} | screen=${finding.screen} | role=${finding.role}${label} | node=${finding.nodeId} | ancestor=${ancestor} — ${finding.message}`,
    )
  }
  return lines.join('\n')
}

/** Format an `AgentReadinessResult` as concise human-readable lines for CLI output. */
export function formatAgentReadinessResult(result: AgentReadinessResult): string {
  const { report } = result
  const verdict =
    result.status === 'agent_ready'
      ? 'PASS (agent_ready)'
      : `FAIL (fallback_required: ${result.reasons.join(', ')})`
  const header = `[${result.screen}] ${verdict} — ${report.totalNodes} nodes, ${report.actionableNodes} actionable, ${report.errorCount} error(s), ${report.warningCount} warning(s)`
  if (result.findings.length === 0) {
    return header
  }
  const lines = [header]
  for (const finding of result.findings) {
    const label = finding.name ? ` "${finding.name}"` : ''
    const ancestor = finding.nearestNamedAncestor ?? 'none'
    lines.push(
      `  [${finding.severity.toUpperCase()}] ${finding.code} | screen=${finding.screen} | role=${finding.role}${label} | node=${finding.nodeId} | ancestor=${ancestor} — ${finding.message}`,
    )
  }
  return lines.join('\n')
}
