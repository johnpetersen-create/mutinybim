/** @jest-environment node */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import {
  agentReadinessFromReport,
  axTreeSnapshotSchema,
  checkAccessibilityTree,
  evaluateAgentReadiness,
  formatAgentReadinessResult,
  formatAxTreeCheckReport,
  parseAccessibilityTree,
  type AxTreeSnapshot,
} from '../src/editor/accessibility/ax-tree-checker'
import {
  captureDomAxTree,
  normalizeCdpAxTree,
  serializeAxTreeSnapshot,
  type DomDocumentLike,
  type DomElementLike,
} from '../src/editor/accessibility/ax-tree-capture'
import {
  captureDomAxTree as exportedCaptureDom,
  checkAccessibilityTree as exportedChecker,
  evaluateAgentReadiness as exportedEvaluator,
  normalizeCdpAxTree as exportedNormalizeCdp,
  serializeAxTreeSnapshot as exportedSerializer,
} from '../src/index'

const FIXTURES_DIR = path.join(__dirname, 'fixtures')
const SHOWCASE_TOOLBAR_FIXTURE = path.join(FIXTURES_DIR, 'showcase-main-toolbar.axtree.json')
const SHOWCASE_SHEET_FIXTURE = path.join(FIXTURES_DIR, 'showcase-sheet-view.axtree.json')
const SHOWCASE_INSPECTOR_FIXTURE = path.join(FIXTURES_DIR, 'showcase-inspector-panel.axtree.json')
const SHOWCASE_RENDER_EXPORT_FIXTURE = path.join(
  FIXTURES_DIR,
  'showcase-render-export-dialog.axtree.json',
)

describe('offline accessibility tree checker', () => {
  it('is re-exported from the @permitzip/bim-editor root barrel', () => {
    expect(exportedChecker).toBe(checkAccessibilityTree)
    expect(exportedEvaluator).toBe(evaluateAgentReadiness)
    expect(exportedNormalizeCdp).toBe(normalizeCdpAxTree)
    expect(exportedCaptureDom).toBe(captureDomAxTree)
    expect(exportedSerializer).toBe(serializeAxTreeSnapshot)
  })

  it('passes a clean accessibility tree as agent-ready with zero errors or warnings', () => {
    const tree: AxTreeSnapshot = {
      nodes: [
        {
          nodeId: '1',
          role: { type: 'role', value: 'RootWebArea' },
          name: { type: 'computedString', value: 'Editor' },
          childIds: ['2'],
        },
        {
          nodeId: '2',
          role: { type: 'role', value: 'toolbar' },
          name: { type: 'computedString', value: 'Main toolbar' },
          parentId: '1',
          childIds: ['3', '4', '5'],
        },
        {
          nodeId: '3',
          role: { type: 'role', value: 'button' },
          name: { type: 'computedString', value: 'Save' },
          parentId: '2',
        },
        {
          nodeId: '4',
          role: { type: 'role', value: 'switch' },
          name: { type: 'computedString', value: 'Snap to grid' },
          properties: [{ name: 'checked', value: { type: 'tristate', value: 'true' } }],
          parentId: '2',
        },
        {
          nodeId: '5',
          role: { type: 'role', value: 'textbox' },
          name: { type: 'computedString', value: 'Search views' },
          parentId: '2',
        },
      ],
    }

    const report = checkAccessibilityTree(tree, { screen: 'editor-clean' })
    expect(report.agentReady).toBe(true)
    expect(report.screen).toBe('editor-clean')
    expect(report.totalNodes).toBe(5)
    expect(report.actionableNodes).toBe(3)
    expect(report.errorCount).toBe(0)
    expect(report.warningCount).toBe(0)
    expect(report.findings).toEqual([])
    expect(formatAxTreeCheckReport(report)).toContain('PASS (agent-ready)')
  })

  it('reports error findings for unnamed button, link, and textbox with screen, role, and nearest named ancestor', () => {
    const tree: AxTreeSnapshot = {
      nodes: [
        {
          nodeId: 'root',
          role: { type: 'role', value: 'RootWebArea' },
          name: { type: 'computedString', value: 'Showcase' },
          childIds: ['tb'],
        },
        {
          nodeId: 'tb',
          role: { type: 'role', value: 'toolbar' },
          name: { type: 'computedString', value: 'Model tools' },
          parentId: 'root',
          childIds: ['wrap', 'disabled-btn', 'ignored-btn'],
        },
        {
          nodeId: 'wrap',
          role: { type: 'role', value: 'generic' },
          parentId: 'tb',
          childIds: ['b1', 'l1', 't1'],
        },
        {
          nodeId: 'b1',
          role: { type: 'role', value: 'button' },
          parentId: 'wrap',
        },
        {
          nodeId: 'l1',
          role: { type: 'role', value: 'link' },
          name: { type: 'computedString', value: '   ' },
          parentId: 'wrap',
        },
        {
          nodeId: 't1',
          role: { type: 'role', value: 'textbox' },
          name: { type: 'computedString', value: '' },
          parentId: 'wrap',
        },
        {
          nodeId: 'disabled-btn',
          role: { type: 'role', value: 'button' },
          properties: [{ name: 'disabled', value: { type: 'boolean', value: true } }],
          parentId: 'tb',
        },
        {
          nodeId: 'ignored-btn',
          ignored: true,
          role: { type: 'role', value: 'button' },
          parentId: 'tb',
        },
      ],
    }

    const report = checkAccessibilityTree(tree, { screen: 'model-toolbar' })
    expect(report.agentReady).toBe(false)
    expect(report.actionableNodes).toBe(3)
    expect(report.errorCount).toBe(3)
    expect(report.warningCount).toBe(0)
    expect(report.errors.map((f) => ({ code: f.code, role: f.role, nodeId: f.nodeId, screen: f.screen, ancestor: f.nearestNamedAncestor }))).toEqual([
      { code: 'unnamed-actionable', role: 'button', nodeId: 'b1', screen: 'model-toolbar', ancestor: 'toolbar "Model tools"' },
      { code: 'unnamed-actionable', role: 'link', nodeId: 'l1', screen: 'model-toolbar', ancestor: 'toolbar "Model tools"' },
      { code: 'unnamed-actionable', role: 'textbox', nodeId: 't1', screen: 'model-toolbar', ancestor: 'toolbar "Model tools"' },
    ])
  })

  it('reports an error when the tree is empty or contains only ignored nodes', () => {
    const emptyReport = checkAccessibilityTree({ nodes: [] }, { screen: 'empty-screen' })
    expect(emptyReport.agentReady).toBe(false)
    expect(emptyReport.errorCount).toBe(1)
    expect(emptyReport.errors[0]).toMatchObject({
      severity: 'error',
      code: 'empty-tree',
      screen: 'empty-screen',
    })

    const ignoredOnlyReport = checkAccessibilityTree(
      {
        nodes: [
          { nodeId: '1', ignored: true, role: { type: 'role', value: 'generic' } },
          { nodeId: '2', ignored: true, role: { type: 'role', value: 'button' } },
        ],
      },
      { screen: 'ignored-only' },
    )
    expect(ignoredOnlyReport.agentReady).toBe(false)
    expect(ignoredOnlyReport.errorCount).toBe(1)
    expect(ignoredOnlyReport.errors[0]).toMatchObject({
      severity: 'error',
      code: 'empty-tree',
      screen: 'ignored-only',
    })
  })

  it('reports an error when the tree is explicitly truncated or has dangling childIds', () => {
    const explicitTruncated = checkAccessibilityTree(
      {
        truncated: true,
        nodes: [
          { nodeId: '1', role: { type: 'role', value: 'RootWebArea' }, name: { value: 'Editor' } },
        ],
      },
      { screen: 'explicit-trunc' },
    )
    expect(explicitTruncated.agentReady).toBe(false)
    expect(explicitTruncated.errors).toEqual([
      expect.objectContaining({
        severity: 'error',
        code: 'truncated-tree',
        screen: 'explicit-trunc',
        nodeId: '1',
      }),
    ])

    const danglingChildren = checkAccessibilityTree(
      {
        nodes: [
          {
            nodeId: '1',
            role: { type: 'role', value: 'RootWebArea' },
            name: { value: 'Showcase' },
            childIds: ['2'],
          },
          {
            nodeId: '2',
            role: { type: 'role', value: 'toolbar' },
            name: { value: 'Model tools' },
            parentId: '1',
            childIds: ['3', 'missing-99'],
          },
          {
            nodeId: '3',
            role: { type: 'role', value: 'button' },
            name: { value: 'Select' },
            parentId: '2',
          },
        ],
      },
      { screen: 'dangling-children' },
    )
    expect(danglingChildren.agentReady).toBe(false)
    expect(danglingChildren.errors).toEqual([
      expect.objectContaining({
        severity: 'error',
        code: 'truncated-tree',
        screen: 'dangling-children',
        role: 'toolbar',
        nodeId: '2',
        name: 'Model tools',
        nearestNamedAncestor: 'RootWebArea "Showcase"',
      }),
    ])
    expect(danglingChildren.errors[0]?.message).toContain('missing-99')
  })

  it('warns on duplicate accessible names among sibling actionable nodes with the same role', () => {
    const tree: AxTreeSnapshot = {
      nodes: [
        {
          nodeId: '1',
          role: { value: 'toolbar' },
          name: { value: 'Quick actions' },
          childIds: ['2', '3', '4', '5'],
        },
        {
          nodeId: '2',
          role: { value: 'button' },
          name: { value: 'Delete' },
          parentId: '1',
        },
        {
          nodeId: '3',
          role: { value: 'button' },
          name: { value: '  delete ' },
          parentId: '1',
        },
        {
          // Different role with same name should not collide with button
          nodeId: '4',
          role: { value: 'link' },
          name: { value: 'Delete' },
          parentId: '1',
        },
        {
          // Separate container with same button name should not collide with siblings under node 1
          nodeId: '5',
          role: { value: 'group' },
          name: { value: 'Secondary' },
          parentId: '1',
          childIds: ['6'],
        },
        {
          nodeId: '6',
          role: { value: 'button' },
          name: { value: 'Delete' },
          parentId: '5',
        },
      ],
    }

    const report = checkAccessibilityTree(tree, { screen: 'quick-actions' })
    expect(report.agentReady).toBe(true)
    expect(report.errorCount).toBe(0)
    expect(report.warningCount).toBe(1)
    expect(report.warnings[0]).toMatchObject({
      severity: 'warning',
      code: 'duplicate-sibling-name',
      screen: 'quick-actions',
      role: 'button',
      nodeId: '3',
      name: 'delete',
      nearestNamedAncestor: 'toolbar "Quick actions"',
    })
  })

  it('warns on toggleable controls missing a checked or pressed state property', () => {
    const tree: AxTreeSnapshot = {
      nodes: [
        {
          nodeId: '1',
          role: { value: 'toolbar' },
          name: { value: 'View options' },
          childIds: ['2', '3', '4', '5', '6'],
        },
        {
          nodeId: '2',
          role: { value: 'switch' },
          name: { value: 'Dark mode' },
          parentId: '1',
        },
        {
          nodeId: '3',
          role: { value: 'checkbox' },
          name: { value: 'Show grid' },
          properties: [{ name: 'checked', value: { type: 'tristate' } }],
          parentId: '1',
        },
        {
          nodeId: '4',
          role: { value: 'button' },
          name: { value: 'Pin rail' },
          properties: [{ name: 'pressed', value: { type: 'tristate', value: '' } }],
          parentId: '1',
        },
        {
          nodeId: '5',
          role: { value: 'button' },
          name: { value: 'Compact mode' },
          properties: [{ name: 'roledescription', value: { type: 'string', value: 'toggle button' } }],
          parentId: '1',
        },
        {
          // Properly stated toggle should not warn
          nodeId: '6',
          role: { value: 'switch' },
          name: { value: 'Ortho lock' },
          properties: [{ name: 'checked', value: { type: 'tristate', value: 'false' } }],
          parentId: '1',
        },
      ],
    }

    const report = checkAccessibilityTree(tree, { screen: 'view-options' })
    expect(report.agentReady).toBe(true)
    expect(report.errorCount).toBe(0)
    expect(report.warningCount).toBe(4)
    expect(report.warnings.map((w) => ({ code: w.code, nodeId: w.nodeId, role: w.role, ancestor: w.nearestNamedAncestor }))).toEqual([
      { code: 'toggle-missing-state', nodeId: '2', role: 'switch', ancestor: 'toolbar "View options"' },
      { code: 'toggle-missing-state', nodeId: '3', role: 'checkbox', ancestor: 'toolbar "View options"' },
      { code: 'toggle-missing-state', nodeId: '4', role: 'button', ancestor: 'toolbar "View options"' },
      { code: 'toggle-missing-state', nodeId: '5', role: 'button', ancestor: 'toolbar "View options"' },
    ])
  })

  it('rejects malformed payloads at the Zod boundary schema', () => {
    expect(axTreeSnapshotSchema.safeParse(null).success).toBe(false)
    expect(axTreeSnapshotSchema.safeParse({}).success).toBe(false)
    expect(axTreeSnapshotSchema.safeParse({ nodes: 'not-an-array' }).success).toBe(false)
    expect(axTreeSnapshotSchema.safeParse({ nodes: [{}] }).success).toBe(false)
    expect(axTreeSnapshotSchema.safeParse({ nodes: [{ nodeId: '1', childIds: [123] }] }).success).toBe(false)

    const parsed = parseAccessibilityTree({ nodes: [{ nodeId: '' }] }, 'broken.json')
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.error).toContain('broken.json')
    }
  })

  it('validates the saved Showcase editor main-toolbar accessibility tree fixture cleanly', () => {
    const raw: unknown = JSON.parse(readFileSync(SHOWCASE_TOOLBAR_FIXTURE, 'utf8'))
    const parsed = parseAccessibilityTree(raw, 'showcase-main-toolbar.axtree.json')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const report = checkAccessibilityTree(parsed.tree, { screen: 'showcase-main-toolbar' })
    expect(report.agentReady).toBe(true)
    expect(report.errorCount).toBe(0)
    expect(report.warningCount).toBe(0)
    expect(report.actionableNodes).toBeGreaterThanOrEqual(20)
    expect(report.findings).toEqual([])
  })

  it('validates every committed Showcase screen fixture offline with 0 errors and agent_ready status', () => {
    const fixtureFiles = readdirSync(FIXTURES_DIR)
      .filter((name) => name.endsWith('.axtree.json'))
      .sort((a, b) => a.localeCompare(b))

    expect(fixtureFiles).toEqual(
      expect.arrayContaining([
        'showcase-main-toolbar.axtree.json',
        'showcase-sheet-view.axtree.json',
        'showcase-inspector-panel.axtree.json',
        'showcase-render-export-dialog.axtree.json',
      ]),
    )

    for (const fileName of fixtureFiles) {
      const fullPath = path.join(FIXTURES_DIR, fileName)
      const raw: unknown = JSON.parse(readFileSync(fullPath, 'utf8'))
      const parsed = parseAccessibilityTree(raw, fileName)
      expect(parsed.ok).toBe(true)
      if (!parsed.ok) continue

      const readiness = evaluateAgentReadiness(parsed.tree)
      expect(readiness.status).toBe('agent_ready')
      expect(readiness.agentReady).toBe(true)
      expect(readiness.reasons).toEqual([])
      expect(readiness.errors).toEqual([])
      expect(readiness.warnings).toEqual([])
      expect(readiness.report.actionableNodes).toBeGreaterThan(0)
    }
  })

  it('verifies key controls exist in each captured Showcase screen fixture', () => {
    const readNames = (filePath: string): Set<string> => {
      const raw: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
      const parsed = parseAccessibilityTree(raw, filePath)
      if (!parsed.ok) throw new Error(parsed.error)
      return new Set(
        parsed.tree.nodes
          .map((n) => (typeof n.name?.value === 'string' ? n.name.value.trim() : ''))
          .filter((name) => name.length > 0),
      )
    }

    const sheetNames = readNames(SHOWCASE_SHEET_FIXTURE)
    expect(sheetNames.has('Sheet A-101')).toBe(true)
    expect(sheetNames.has('Previous sheet')).toBe(true)
    expect(sheetNames.has('Next sheet')).toBe(true)

    const inspectorNames = readNames(SHOWCASE_INSPECTOR_FIXTURE)
    expect(inspectorNames.has('Properties')).toBe(true)
    expect(inspectorNames.has('Close properties')).toBe(true)
    expect(inspectorNames.has('Edit type')).toBe(true)
    expect(inspectorNames.has('Rotate 90 degrees')).toBe(true)

    const renderNames = readNames(SHOWCASE_RENDER_EXPORT_FIXTURE)
    expect(renderNames.has('Render & Export')).toBe(true)
    expect(renderNames.has('Still Image')).toBe(true)
    expect(renderNames.has('Flythrough')).toBe(true)
    expect(renderNames.has('Render & Download Still')).toBe(true)
  })
})

describe('shared agent-readiness decision rule', () => {
  it('returns agent_ready with empty reasons for a clean tree', () => {
    const tree: AxTreeSnapshot = {
      screen: 'clean-dialog',
      nodes: [
        { nodeId: '1', role: { value: 'dialog' }, name: { value: 'Export' }, childIds: ['2'] },
        { nodeId: '2', role: { value: 'button' }, name: { value: 'Download' }, parentId: '1' },
      ],
    }

    const decision = evaluateAgentReadiness(tree)
    expect(decision.status).toBe('agent_ready')
    expect(decision.agentReady).toBe(true)
    expect(decision.strict).toBe(false)
    expect(decision.screen).toBe('clean-dialog')
    expect(decision.reasons).toEqual([])
    expect(decision.findings).toEqual([])
    expect(decision.warnings).toEqual([])
    expect(formatAgentReadinessResult(decision)).toContain('PASS (agent_ready)')
  })

  it('requires fallback on empty tree, truncated tree, and unnamed actionable controls with deduplicated reasons', () => {
    const emptyDecision = evaluateAgentReadiness({ nodes: [] }, { screen: 'empty' })
    expect(emptyDecision.status).toBe('fallback_required')
    expect(emptyDecision.agentReady).toBe(false)
    expect(emptyDecision.reasons).toEqual(['empty-tree'])

    const combinedDecision = evaluateAgentReadiness(
      {
        truncated: true,
        nodes: [
          {
            nodeId: '1',
            role: { value: 'toolbar' },
            name: { value: 'Actions' },
            childIds: ['2', '3', 'missing-4'],
          },
          { nodeId: '2', role: { value: 'button' }, parentId: '1' },
          { nodeId: '3', role: { value: 'link' }, parentId: '1' },
        ],
      },
      { screen: 'broken-toolbar' },
    )
    expect(combinedDecision.status).toBe('fallback_required')
    expect(combinedDecision.agentReady).toBe(false)
    expect(combinedDecision.reasons).toEqual(['truncated-tree', 'unnamed-actionable'])
    expect(combinedDecision.errors.length).toBe(4)

    const formatted = formatAgentReadinessResult(combinedDecision)
    expect(formatted).toContain('FAIL (fallback_required: truncated-tree, unnamed-actionable)')
    expect(formatted).toContain('screen=broken-toolbar')
    expect(formatted).toContain('ancestor=toolbar "Actions"')
  })

  it('stays agent_ready with advisory warnings by default, and requires fallback in strict mode', () => {
    const tree: AxTreeSnapshot = {
      screen: 'advisory-screen',
      nodes: [
        { nodeId: '1', role: { value: 'toolbar' }, name: { value: 'Tools' }, childIds: ['2', '3', '4'] },
        { nodeId: '2', role: { value: 'button' }, name: { value: 'Apply' }, parentId: '1' },
        { nodeId: '3', role: { value: 'button' }, name: { value: 'Apply' }, parentId: '1' },
        { nodeId: '4', role: { value: 'switch' }, name: { value: 'Auto-fit' }, parentId: '1' },
      ],
    }

    const defaultDecision = evaluateAgentReadiness(tree)
    expect(defaultDecision.status).toBe('agent_ready')
    expect(defaultDecision.agentReady).toBe(true)
    expect(defaultDecision.reasons).toEqual([])
    expect(defaultDecision.warnings.length).toBe(2)

    const strictDecision = evaluateAgentReadiness(tree, { strict: true })
    expect(strictDecision.status).toBe('fallback_required')
    expect(strictDecision.agentReady).toBe(false)
    expect(strictDecision.strict).toBe(true)
    expect(strictDecision.reasons).toEqual(['toggle-missing-state', 'duplicate-sibling-name'])

    const fromReport = agentReadinessFromReport(defaultDecision.report, { strict: true })
    expect(fromReport.status).toBe('fallback_required')
    expect(fromReport.reasons).toEqual(strictDecision.reasons)
  })
})

describe('AX tree fixture capture helpers', () => {
  it('normalizes raw CDP Accessibility.getFullAXTree envelopes, prunes ignored/text leaves, and strips volatile metadata', () => {
    const rawCdpEnvelope = {
      result: {
        nodes: [
          {
            nodeId: '1',
            ignored: false,
            role: { type: 'internalRole', value: 'RootWebArea' },
            name: { type: 'computedString', value: 'Showcase' },
            backendDOMNodeId: 100,
            frameId: 'FRAME-1',
            childIds: ['2'],
          },
          {
            nodeId: '2',
            ignored: true,
            role: { type: 'role', value: 'none' },
            parentId: '1',
            childIds: ['3'],
          },
          {
            nodeId: '3',
            ignored: false,
            role: { type: 'role', value: 'button' },
            name: { type: 'computedString', value: 'Save' },
            backendDOMNodeId: 101,
            properties: [
              { name: 'focusable', value: { type: 'boolean', value: true } },
              { name: 'pressed', value: { type: 'tristate', value: 'false' } },
            ],
            parentId: '2',
            childIds: ['4'],
          },
          {
            nodeId: '4',
            ignored: false,
            role: { type: 'role', value: 'StaticText' },
            name: { type: 'computedString', value: 'Save' },
            parentId: '3',
          },
        ],
      },
    }

    const normalized = normalizeCdpAxTree(rawCdpEnvelope, {
      screen: 'sample-capture',
      capturedFrom: 'http://127.0.0.1:3491/m/showcase-demo',
      pruneIgnored: true,
      pruneTextLeaves: true,
    })
    expect(normalized.ok).toBe(true)
    if (!normalized.ok) return

    expect(normalized.tree.screen).toBe('sample-capture')
    expect(normalized.tree.capturedFrom).toBe('http://127.0.0.1:3491/m/showcase-demo')
    expect(normalized.tree.nodes.map((n) => n.nodeId)).toEqual(['1', '3'])
    expect(normalized.tree.nodes[0]?.childIds).toEqual(['3'])
    expect(normalized.tree.nodes[1]?.parentId).toBe('1')
    expect(normalized.tree.nodes[1]?.backendDOMNodeId).toBeUndefined()
    expect(normalized.tree.nodes[1]?.frameId).toBeUndefined()
    expect(normalized.tree.nodes[1]?.properties).toEqual([
      { name: 'pressed', value: { type: 'tristate', value: 'false' } },
    ])

    const readiness = evaluateAgentReadiness(normalized.tree)
    expect(readiness.status).toBe('agent_ready')

    const serialized = serializeAxTreeSnapshot(normalized.tree)
    expect(serialized.indexOf('"screen"')).toBeLessThan(serialized.indexOf('"nodes"'))
    expect(serialized.endsWith('\n')).toBe(true)
  })

  it('preserves dangling childIds when pruning ignored nodes so truncation detection still fires', () => {
    const normalized = normalizeCdpAxTree(
      {
        nodes: [
          { nodeId: '1', ignored: false, role: { value: 'RootWebArea' }, childIds: ['2'] },
          { nodeId: '2', ignored: true, role: { value: 'none' }, parentId: '1', childIds: ['missing-9'] },
        ],
      },
      { screen: 'cut-short', pruneIgnored: true },
    )
    expect(normalized.ok).toBe(true)
    if (!normalized.ok) return

    const readiness = evaluateAgentReadiness(normalized.tree)
    expect(readiness.status).toBe('fallback_required')
    expect(readiness.reasons).toEqual(['truncated-tree'])
  })

  it('rejects malformed payloads in normalizeCdpAxTree and serializeAxTreeSnapshot', () => {
    const bad = normalizeCdpAxTree({ nodes: 'invalid' }, { screen: 'bad' })
    expect(bad.ok).toBe(false)

    expect(() =>
      serializeAxTreeSnapshot({ nodes: [{ nodeId: '' }] } as unknown as AxTreeSnapshot),
    ).toThrow(/Invalid accessibility tree/)
  })

  it('captures a validated AxTreeSnapshot from a structural DOM tree', () => {
    const makeEl = (
      tagName: string,
      attrs: Record<string, string>,
      textContent: string | null,
      children: DomElementLike[] = [],
      extra?: Partial<DomElementLike>,
    ): DomElementLike => ({
      nodeType: 1,
      tagName,
      textContent,
      children,
      id: attrs.id,
      getAttribute: (name: string) => (name in attrs ? (attrs[name] ?? null) : null),
      hasAttribute: (name: string) => name in attrs,
      ...extra,
    })

    const heading = makeEl('H2', { id: 'dlg-title' }, 'Render & Export')
    const closeBtn = makeEl('BUTTON', { 'aria-label': 'Close' }, '')
    const toggleBtn = makeEl('BUTTON', { 'aria-pressed': 'true' }, 'Auto-save')
    const hiddenEl = makeEl('BUTTON', { 'aria-hidden': 'true' }, '')
    const inputEl = makeEl('INPUT', { id: 'width-input', type: 'number' }, null)
    const labelEl = makeEl('LABEL', { for: 'width-input' }, 'Width')
    const dialog = makeEl('DIV', { role: 'dialog', 'aria-labelledby': 'dlg-title' }, null, [
      heading,
      closeBtn,
      toggleBtn,
      hiddenEl,
      labelEl,
      inputEl,
    ])

    const byId = new Map<string, DomElementLike>([
      ['dlg-title', heading],
      ['width-input', inputEl],
    ])
    const doc: DomDocumentLike = {
      title: 'Showcase Editor',
      body: dialog,
      getElementById: (id) => byId.get(id) ?? null,
      querySelector: (selector) => (selector === 'label[for="width-input"]' ? labelEl : null),
    }

    const snapshot = captureDomAxTree(doc, {
      screen: 'dom-dialog',
      capturedFrom: 'unit-test',
    })
    const readiness = evaluateAgentReadiness(snapshot)
    expect(readiness.status).toBe('agent_ready')
    expect(readiness.report.actionableNodes).toBe(3)
    expect(snapshot.nodes.some((n) => n.name?.value === 'Render & Export')).toBe(true)
    expect(snapshot.nodes.some((n) => n.name?.value === 'Width' && n.role?.value === 'spinbutton')).toBe(
      true,
    )
  })
})
