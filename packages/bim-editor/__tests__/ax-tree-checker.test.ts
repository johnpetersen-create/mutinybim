/** @jest-environment node */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  axTreeSnapshotSchema,
  checkAccessibilityTree,
  formatAxTreeCheckReport,
  parseAccessibilityTree,
  type AxTreeSnapshot,
} from '../src/editor/accessibility/ax-tree-checker'
import { checkAccessibilityTree as exportedChecker } from '../src/index'

const SHOWCASE_TOOLBAR_FIXTURE = path.join(__dirname, 'fixtures/showcase-main-toolbar.axtree.json')

describe('offline accessibility tree checker', () => {
  it('is re-exported from the @permitzip/bim-editor root barrel', () => {
    expect(exportedChecker).toBe(checkAccessibilityTree)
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
})
