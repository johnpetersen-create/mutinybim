import { z } from 'zod'
import {
  axTreeSnapshotSchema,
  parseAccessibilityTree,
  type AxNode,
  type AxProperty,
  type AxTreeSnapshot,
  type AxValue,
  type ParseAxTreeResult,
} from './ax-tree-checker'

/**
 * Reusable fixture capture and normalization helpers for saved CDP
 * `Accessibility.getFullAXTree` snapshots and live DOM / React test trees.
 *
 * Pure and schema-validated at the boundary so UI tests and CLI scripts can
 * save or refresh offline `.axtree.json` fixtures cleanly without duplicating
 * schema rules.
 */

export interface CaptureAxTreeOptions {
  /** Human-readable screen identifier (e.g. `showcase-sheet-view`). */
  readonly screen: string
  /** Optional disposable Showcase URL or render description. */
  readonly capturedFrom?: string
  /** Optional explicit truncation marker. */
  readonly truncated?: boolean
  /**
   * When true, strips ignored nodes and re-parents their non-ignored
   * descendants onto the nearest non-ignored ancestor so no `childIds` dangle.
   * Defaults to `false`.
   */
  readonly pruneIgnored?: boolean
  /**
   * When true, strips `StaticText` and `InlineTextBox` leaf nodes (whose text
   * is already reflected in parent accessible names) to keep committed fixtures
   * compact and focused on landmarks and controls. Defaults to `false`.
   */
  readonly pruneTextLeaves?: boolean
  /**
   * When true (default), strips session-specific CDP fields (`backendDOMNodeId`,
   * `frameId`) and non-semantic properties (e.g. `focusable`, `focused`) so
   * saved fixtures remain deterministic across runs.
   */
  readonly normalizeForFixture?: boolean
}

const SEMANTIC_AX_PROPERTIES: ReadonlySet<string> = new Set<string>([
  'disabled',
  'hidden',
  'hiddenroot',
  'checked',
  'pressed',
  'expanded',
  'haspopup',
  'selected',
  'required',
  'readonly',
  'roledescription',
  'modal',
  'level',
  'valuemin',
  'valuemax',
  'valuetext',
  'aria-checked',
  'aria-pressed',
  'aria-roledescription',
  'toggle',
  'toggleable',
])

const TEXT_LEAF_ROLES: ReadonlySet<string> = new Set<string>([
  'statictext',
  'inlinetextbox',
  'linebreak',
])

const cdpEnvelopeSchema = z.looseObject({
  result: z.looseObject({
    nodes: z.array(z.unknown()),
  }),
})

function cleanAxValue(value: AxValue | undefined): AxValue | undefined {
  if (!value) return undefined
  if (value.value === undefined) return undefined
  if (typeof value.value === 'string' && value.value.trim().length === 0) return undefined
  return {
    ...(value.type !== undefined ? { type: value.type } : {}),
    value: value.value,
  }
}

function cleanProperties(
  properties: readonly AxProperty[] | undefined,
  normalizeForFixture: boolean,
): readonly AxProperty[] | undefined {
  if (!properties || properties.length === 0) return undefined
  const kept: AxProperty[] = []
  for (const prop of properties) {
    if (normalizeForFixture && !SEMANTIC_AX_PROPERTIES.has(prop.name.toLowerCase())) {
      continue
    }
    const cleanedValue: AxValue = {
      ...(prop.value.type !== undefined ? { type: prop.value.type } : {}),
      ...(prop.value.value !== undefined ? { value: prop.value.value } : {}),
    }
    kept.push({ name: prop.name, value: cleanedValue })
  }
  return kept.length > 0 ? kept : undefined
}

function isTextLeaf(node: AxNode): boolean {
  const role = typeof node.role?.value === 'string' ? node.role.value.trim().toLowerCase() : ''
  return TEXT_LEAF_ROLES.has(role)
}

function pruneNodesAndReparent(
  nodes: readonly AxNode[],
  shouldDrop: (node: AxNode) => boolean,
): readonly AxNode[] {
  const nodesById = new Map<string, AxNode>()
  const parentByChild = new Map<string, string>()
  for (const node of nodes) {
    nodesById.set(node.nodeId, node)
    if (node.parentId !== undefined) {
      parentByChild.set(node.nodeId, node.parentId)
    }
  }
  for (const node of nodes) {
    if (!node.childIds) continue
    for (const childId of node.childIds) {
      if (!parentByChild.has(childId)) {
        parentByChild.set(childId, node.nodeId)
      }
    }
  }

  const dropIds = new Set<string>()
  for (const node of nodes) {
    if (shouldDrop(node)) {
      dropIds.add(node.nodeId)
    }
  }

  function collectKeptDescendants(nodeId: string, visited: Set<string>): string[] {
    if (visited.has(nodeId)) return []
    visited.add(nodeId)
    const node = nodesById.get(nodeId)
    if (!node) {
      // Preserve dangling child IDs so truncation checks still catch cut-short trees.
      return [nodeId]
    }
    if (!dropIds.has(nodeId)) {
      return [nodeId]
    }
    if (!node.childIds || node.childIds.length === 0) {
      return []
    }
    const collected: string[] = []
    for (const childId of node.childIds) {
      collected.push(...collectKeptDescendants(childId, visited))
    }
    return collected
  }

  function findKeptAncestor(nodeId: string): string | undefined {
    const visited = new Set<string>([nodeId])
    let current = parentByChild.get(nodeId)
    while (current !== undefined && !visited.has(current)) {
      visited.add(current)
      if (!dropIds.has(current) && nodesById.has(current)) {
        return current
      }
      current = parentByChild.get(current)
    }
    return undefined
  }

  const result: AxNode[] = []
  for (const node of nodes) {
    if (dropIds.has(node.nodeId)) continue
    const nextParentId = findKeptAncestor(node.nodeId)
    let nextChildIds: string[] | undefined
    if (node.childIds && node.childIds.length > 0) {
      const expanded: string[] = []
      const seenChildren = new Set<string>()
      for (const childId of node.childIds) {
        const visited = new Set<string>([node.nodeId])
        for (const keptId of collectKeptDescendants(childId, visited)) {
          if (!seenChildren.has(keptId)) {
            seenChildren.add(keptId)
            expanded.push(keptId)
          }
        }
      }
      if (expanded.length > 0) {
        nextChildIds = expanded
      }
    }

    result.push({
      nodeId: node.nodeId,
      ...(node.ignored !== undefined ? { ignored: node.ignored } : {}),
      ...(node.role !== undefined ? { role: node.role } : {}),
      ...(node.name !== undefined ? { name: node.name } : {}),
      ...(node.description !== undefined ? { description: node.description } : {}),
      ...(node.value !== undefined ? { value: node.value } : {}),
      ...(node.properties !== undefined ? { properties: node.properties } : {}),
      ...(nextParentId !== undefined ? { parentId: nextParentId } : {}),
      ...(nextChildIds !== undefined ? { childIds: nextChildIds } : {}),
      ...(node.backendDOMNodeId !== undefined ? { backendDOMNodeId: node.backendDOMNodeId } : {}),
      ...(node.frameId !== undefined ? { frameId: node.frameId } : {}),
    })
  }
  return result
}

/**
 * Validate and normalize a raw Chrome DevTools Protocol
 * `Accessibility.getFullAXTree` response into a deterministic `AxTreeSnapshot`.
 */
export function normalizeCdpAxTree(
  rawCdpPayload: unknown,
  options: CaptureAxTreeOptions,
): ParseAxTreeResult {
  const envelope = cdpEnvelopeSchema.safeParse(rawCdpPayload)
  const candidate = envelope.success ? envelope.data.result : rawCdpPayload

  const parsed = parseAccessibilityTree(candidate, options.screen)
  if (!parsed.ok) {
    return parsed
  }

  const normalizeForFixture = options.normalizeForFixture !== false
  const pruneIgnored = options.pruneIgnored === true
  const pruneTextLeaves = options.pruneTextLeaves === true

  const workingNodes =
    pruneIgnored || pruneTextLeaves
      ? pruneNodesAndReparent(
          parsed.tree.nodes,
          (node) => (pruneIgnored && node.ignored === true) || (pruneTextLeaves && isTextLeaf(node)),
        )
      : parsed.tree.nodes

  const normalizedNodes: AxNode[] = workingNodes.map((node) => {
    const role = cleanAxValue(node.role)
    const name = cleanAxValue(node.name)
    const description = cleanAxValue(node.description)
    const value = cleanAxValue(node.value)
    const properties = cleanProperties(node.properties, normalizeForFixture)
    const childIds = node.childIds && node.childIds.length > 0 ? [...node.childIds] : undefined

    return {
      nodeId: node.nodeId,
      ...(node.ignored !== undefined ? { ignored: node.ignored } : {}),
      ...(role !== undefined ? { role } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(value !== undefined ? { value } : {}),
      ...(properties !== undefined ? { properties } : {}),
      ...(node.parentId !== undefined ? { parentId: node.parentId } : {}),
      ...(childIds !== undefined ? { childIds } : {}),
      ...(!normalizeForFixture && node.backendDOMNodeId !== undefined
        ? { backendDOMNodeId: node.backendDOMNodeId }
        : {}),
      ...(!normalizeForFixture && node.frameId !== undefined ? { frameId: node.frameId } : {}),
    }
  })

  const screen = options.screen.trim()
  const snapshotCandidate: AxTreeSnapshot = {
    ...(screen.length > 0 ? { screen } : {}),
    ...(options.capturedFrom ? { capturedFrom: options.capturedFrom } : {}),
    truncated: options.truncated ?? parsed.tree.truncated ?? false,
    nodes: normalizedNodes,
  }

  return parseAccessibilityTree(snapshotCandidate, options.screen)
}

/** Structural DOM element subset so `captureDomAxTree` runs cleanly in browsers and jsdom. */
export interface DomElementLike {
  readonly nodeType: number
  readonly tagName: string
  readonly id?: string
  readonly textContent: string | null
  readonly children: ArrayLike<DomElementLike>
  readonly ownerDocument?: DomDocumentLike | null
  getAttribute(name: string): string | null
  hasAttribute(name: string): boolean
  readonly disabled?: boolean
  readonly checked?: boolean
  readonly value?: string
}

export interface DomDocumentLike {
  readonly title?: string
  readonly body?: DomElementLike | null
  readonly documentElement?: DomElementLike | null
  getElementById(id: string): DomElementLike | null
  querySelector?(selector: string): DomElementLike | null
}

const SKIPPED_TAGS: ReadonlySet<string> = new Set<string>([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'PATH',
  'HEAD',
  'META',
  'LINK',
])

const NAME_FROM_CONTENT_ROLES: ReadonlySet<string> = new Set<string>([
  'button',
  'link',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'option',
  'treeitem',
  'checkbox',
  'radio',
  'switch',
  'togglebutton',
  'heading',
])

function isDocumentLike(root: DomElementLike | DomDocumentLike): root is DomDocumentLike {
  return !('tagName' in root)
}

function deriveImplicitRole(el: DomElementLike): string {
  const explicit = el.getAttribute('role')?.trim().split(/\s+/)[0]
  if (explicit && explicit !== 'presentation' && explicit !== 'none') {
    return explicit
  }
  const tag = el.tagName.toUpperCase()
  switch (tag) {
    case 'BUTTON':
      return 'button'
    case 'A':
      return el.hasAttribute('href') ? 'link' : 'generic'
    case 'SELECT':
      return 'combobox'
    case 'OPTION':
      return 'option'
    case 'TEXTAREA':
      return 'textbox'
    case 'NAV':
      return 'navigation'
    case 'MAIN':
      return 'main'
    case 'DIALOG':
      return 'dialog'
    case 'ASIDE':
      return 'complementary'
    case 'HEADER':
      return 'banner'
    case 'FOOTER':
      return 'contentinfo'
    case 'FORM':
      return 'form'
    case 'H1':
    case 'H2':
    case 'H3':
    case 'H4':
    case 'H5':
    case 'H6':
      return 'heading'
    case 'INPUT': {
      const inputType = (el.getAttribute('type') ?? 'text').trim().toLowerCase()
      if (inputType === 'button' || inputType === 'submit' || inputType === 'reset') return 'button'
      if (inputType === 'checkbox') return 'checkbox'
      if (inputType === 'radio') return 'radio'
      if (inputType === 'range') return 'slider'
      if (inputType === 'number') return 'spinbutton'
      if (inputType === 'search') return 'searchbox'
      if (inputType === 'hidden') return 'none'
      return 'textbox'
    }
    default:
      return 'generic'
  }
}

function collapseWhitespace(text: string | null | undefined): string | null {
  if (!text) return null
  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized.length > 0 ? normalized : null
}

function computeDomAccessibleName(
  el: DomElementLike,
  role: string,
  doc: DomDocumentLike | null,
): string | null {
  const labelledBy = el.getAttribute('aria-labelledby')?.trim()
  if (labelledBy && doc) {
    const parts: string[] = []
    for (const id of labelledBy.split(/\s+/)) {
      const refEl = doc.getElementById(id)
      const text = collapseWhitespace(refEl?.textContent)
      if (text) parts.push(text)
    }
    if (parts.length > 0) return parts.join(' ')
  }

  const ariaLabel = collapseWhitespace(el.getAttribute('aria-label'))
  if (ariaLabel) return ariaLabel

  const id = el.getAttribute('id')?.trim() ?? el.id?.trim()
  if (id && doc?.querySelector) {
    const escapedId = id.replace(/["\\]/g, '\\$&')
    const labelEl = doc.querySelector(`label[for="${escapedId}"]`)
    const labelText = collapseWhitespace(labelEl?.textContent)
    if (labelText) return labelText
  }

  const alt = collapseWhitespace(el.getAttribute('alt'))
  if (alt) return alt

  if (NAME_FROM_CONTENT_ROLES.has(role.toLowerCase())) {
    const text = collapseWhitespace(el.textContent)
    if (text) return text
  }

  const title = collapseWhitespace(el.getAttribute('title'))
  if (title) return title

  const placeholder = collapseWhitespace(el.getAttribute('placeholder'))
  if (placeholder) return placeholder

  return null
}

function extractDomProperties(el: DomElementLike, role: string): readonly AxProperty[] | undefined {
  const props: AxProperty[] = []
  const normalizedRole = role.toLowerCase()

  if (el.hasAttribute('disabled') || el.disabled === true || el.getAttribute('aria-disabled') === 'true') {
    props.push({ name: 'disabled', value: { type: 'boolean', value: true } })
  }

  const ariaPressed = el.getAttribute('aria-pressed')?.trim().toLowerCase()
  if (ariaPressed === 'true' || ariaPressed === 'false' || ariaPressed === 'mixed') {
    props.push({ name: 'pressed', value: { type: 'tristate', value: ariaPressed } })
  }

  const ariaChecked = el.getAttribute('aria-checked')?.trim().toLowerCase()
  if (ariaChecked === 'true' || ariaChecked === 'false' || ariaChecked === 'mixed') {
    props.push({ name: 'checked', value: { type: 'tristate', value: ariaChecked } })
  } else if (
    (normalizedRole === 'checkbox' || normalizedRole === 'radio') &&
    typeof el.checked === 'boolean'
  ) {
    props.push({ name: 'checked', value: { type: 'tristate', value: String(el.checked) } })
  }

  const ariaExpanded = el.getAttribute('aria-expanded')?.trim().toLowerCase()
  if (ariaExpanded === 'true' || ariaExpanded === 'false') {
    props.push({ name: 'expanded', value: { type: 'boolean', value: ariaExpanded === 'true' } })
  }

  const ariaHasPopup = el.getAttribute('aria-haspopup')?.trim()
  if (ariaHasPopup && ariaHasPopup !== 'false') {
    props.push({ name: 'hasPopup', value: { type: 'token', value: ariaHasPopup } })
  }

  const ariaSelected = el.getAttribute('aria-selected')?.trim().toLowerCase()
  if (ariaSelected === 'true' || ariaSelected === 'false') {
    props.push({ name: 'selected', value: { type: 'boolean', value: ariaSelected === 'true' } })
  }

  const roleDesc = collapseWhitespace(el.getAttribute('aria-roledescription'))
  if (roleDesc) {
    props.push({ name: 'roledescription', value: { type: 'string', value: roleDesc } })
  }

  const ariaModal = el.getAttribute('aria-modal')?.trim().toLowerCase()
  if (ariaModal === 'true') {
    props.push({ name: 'modal', value: { type: 'boolean', value: true } })
  }

  return props.length > 0 ? props : undefined
}

/**
 * Capture a CDP-compatible `AxTreeSnapshot` from a live DOM element or document
 * (browser or jsdom), validating the result against `axTreeSnapshotSchema`.
 */
export function captureDomAxTree(
  root: DomElementLike | DomDocumentLike,
  options: { readonly screen: string; readonly capturedFrom?: string },
): AxTreeSnapshot {
  const doc: DomDocumentLike | null = isDocumentLike(root) ? root : (root.ownerDocument ?? null)
  const startElement: DomElementLike | null = isDocumentLike(root)
    ? (root.body ?? root.documentElement ?? null)
    : root

  let nextId = 1
  const allocateId = () => String(nextId++)

  const nodes: AxNode[] = []
  const rootId = allocateId()
  const rootTitle = collapseWhitespace(doc?.title) ?? options.screen

  function visit(el: DomElementLike, parentId: string): string | null {
    if (el.nodeType !== 1) return null
    const tag = el.tagName.toUpperCase()
    if (SKIPPED_TAGS.has(tag)) return null
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') {
      return null
    }

    const role = deriveImplicitRole(el)
    if (role === 'none') return null

    const nodeId = allocateId()
    const name = computeDomAccessibleName(el, role, doc)
    const properties = extractDomProperties(el, role)

    const placeholderIndex = nodes.length
    nodes.push({ nodeId })

    const childIds: string[] = []
    for (let i = 0; i < el.children.length; i += 1) {
      const child = el.children[i]
      if (!child) continue
      const childId = visit(child, nodeId)
      if (childId !== null) {
        childIds.push(childId)
      }
    }

    nodes[placeholderIndex] = {
      nodeId,
      ignored: false,
      role: { type: 'role', value: role },
      ...(name !== null ? { name: { type: 'computedString', value: name } } : {}),
      ...(properties !== undefined ? { properties } : {}),
      parentId,
      ...(childIds.length > 0 ? { childIds } : {}),
    }

    return nodeId
  }

  nodes.push({ nodeId: rootId })
  const rootChildIds: string[] = []
  if (startElement) {
    const childId = visit(startElement, rootId)
    if (childId !== null) {
      rootChildIds.push(childId)
    }
  }
  nodes[0] = {
    nodeId: rootId,
    ignored: false,
    role: { type: 'role', value: 'RootWebArea' },
    name: { type: 'computedString', value: rootTitle },
    ...(rootChildIds.length > 0 ? { childIds: rootChildIds } : {}),
  }

  const snapshot: AxTreeSnapshot = {
    screen: options.screen.trim(),
    ...(options.capturedFrom ? { capturedFrom: options.capturedFrom } : {}),
    truncated: false,
    nodes,
  }
  return axTreeSnapshotSchema.parse(snapshot)
}

/**
 * Validate an `AxTreeSnapshot` against `axTreeSnapshotSchema` and serialize it
 * as deterministic 2-space formatted JSON suitable for committing as a fixture.
 */
export function serializeAxTreeSnapshot(snapshot: AxTreeSnapshot): string {
  const parsed = parseAccessibilityTree(snapshot, snapshot.screen)
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  const { screen, capturedFrom, truncated, nodes, ...rest } = parsed.tree as AxTreeSnapshot &
    Record<string, unknown>
  const ordered = {
    ...(screen !== undefined ? { screen } : {}),
    ...(capturedFrom !== undefined ? { capturedFrom } : {}),
    ...(truncated !== undefined ? { truncated } : {}),
    ...rest,
    nodes,
  }
  return `${JSON.stringify(ordered, null, 2)}\n`
}
