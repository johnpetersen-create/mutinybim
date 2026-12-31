/** @jest-environment node */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DEFAULT_AX_TREE_FIXTURES_DIR, runAxTreeCheck } from '../check-ax-tree'

const SHOWCASE_TOOLBAR_FIXTURE = path.join(
  DEFAULT_AX_TREE_FIXTURES_DIR,
  'showcase-main-toolbar.axtree.json',
)
const SHOWCASE_SHEET_FIXTURE = path.join(
  DEFAULT_AX_TREE_FIXTURES_DIR,
  'showcase-sheet-view.axtree.json',
)

describe('check-ax-tree CLI runner', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'mutiny-ax-tree-cli-'))
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  function capture() {
    const out: string[] = []
    const err: string[] = []
    return {
      out,
      err,
      io: {
        stdout: (line: string) => out.push(line),
        stderr: (line: string) => err.push(line),
      },
    }
  }

  it('defaults to checking all committed Showcase fixtures when invoked with no arguments and exits 0', () => {
    const { out, err, io } = capture()
    const code = runAxTreeCheck([], io)
    expect(code).toBe(0)
    expect(err).toEqual([])
    const text = out.join('\n')
    expect(text).toContain('[showcase-main-toolbar] PASS (agent_ready)')
    expect(text).toContain('[showcase-sheet-view] PASS (agent_ready)')
    expect(text).toContain('[showcase-inspector-panel] PASS (agent_ready)')
    expect(text).toContain('[showcase-render-export-dialog] PASS (agent_ready)')
  })

  it('supports checking a directory of *.axtree.json fixtures and exits 0 when clean', () => {
    const { out, err, io } = capture()
    const code = runAxTreeCheck([DEFAULT_AX_TREE_FIXTURES_DIR], io)
    expect(code).toBe(0)
    expect(err).toEqual([])
    expect(out.length).toBeGreaterThanOrEqual(4)
  })

  it('supports multi-file execution across clean, finding, and unreadable inputs with exact exit codes', () => {
    const clean = capture()
    expect(runAxTreeCheck([SHOWCASE_TOOLBAR_FIXTURE, SHOWCASE_SHEET_FIXTURE], clean.io)).toBe(0)
    expect(clean.err).toEqual([])
    expect(clean.out.join('\n')).toContain('[showcase-main-toolbar] PASS (agent_ready)')
    expect(clean.out.join('\n')).toContain('[showcase-sheet-view] PASS (agent_ready)')

    const brokenPath = path.join(tempDir, 'broken.axtree.json')
    writeFileSync(
      brokenPath,
      JSON.stringify({
        nodes: [
          { nodeId: '1', role: { value: 'toolbar' }, name: { value: 'Tools' }, childIds: ['2'] },
          { nodeId: '2', role: { value: 'button' }, parentId: '1' },
        ],
      }),
      'utf8',
    )

    const mixedFindings = capture()
    expect(runAxTreeCheck([SHOWCASE_TOOLBAR_FIXTURE, brokenPath], mixedFindings.io)).toBe(1)
    expect(mixedFindings.err).toEqual([])
    expect(mixedFindings.out.join('\n')).toContain('[showcase-main-toolbar] PASS (agent_ready)')
    expect(mixedFindings.out.join('\n')).toContain(
      '[broken] FAIL (fallback_required: unnamed-actionable)',
    )
    expect(mixedFindings.out.join('\n')).toContain('ancestor=toolbar "Tools"')

    const mixedUnreadable = capture()
    expect(
      runAxTreeCheck([brokenPath, path.join(tempDir, 'missing.axtree.json')], mixedUnreadable.io),
    ).toBe(2)
    expect(mixedUnreadable.err.join('\n')).toContain('could not read')
  })

  it('supports --json and --screen override with agent-readiness status and reasons', () => {
    const { out, err, io } = capture()
    const code = runAxTreeCheck(
      [SHOWCASE_TOOLBAR_FIXTURE, '--screen', 'custom-toolbar', '--json'],
      io,
    )
    expect(code).toBe(0)
    expect(err).toEqual([])
    const parsed: unknown = JSON.parse(out.join('\n'))
    expect(parsed).toMatchObject({
      screen: 'custom-toolbar',
      status: 'agent_ready',
      agentReady: true,
      reasons: [],
      errorCount: 0,
      warningCount: 0,
    })
  })

  it('exits 1 when a tree has error findings (unnamed actionable control)', () => {
    const filePath = path.join(tempDir, 'unnamed.axtree.json')
    writeFileSync(
      filePath,
      JSON.stringify({
        nodes: [
          { nodeId: '1', role: { value: 'toolbar' }, name: { value: 'Tools' }, childIds: ['2'] },
          { nodeId: '2', role: { value: 'button' }, parentId: '1' },
        ],
      }),
      'utf8',
    )

    const { out, err, io } = capture()
    const code = runAxTreeCheck([filePath], io)
    expect(code).toBe(1)
    expect(err).toEqual([])
    const text = out.join('\n')
    expect(text).toContain('FAIL (fallback_required: unnamed-actionable)')
    expect(text).toContain('unnamed-actionable')
    expect(text).toContain('screen=unnamed')
    expect(text).toContain('role=button')
    expect(text).toContain('toolbar "Tools"')
  })

  it('exits 0 on warning-only trees by default and exits 1 with --strict', () => {
    const filePath = path.join(tempDir, 'warnings-only.axtree.json')
    writeFileSync(
      filePath,
      JSON.stringify({
        nodes: [
          {
            nodeId: '1',
            role: { value: 'toolbar' },
            name: { value: 'Actions' },
            childIds: ['2', '3', '4'],
          },
          { nodeId: '2', role: { value: 'button' }, name: { value: 'Run' }, parentId: '1' },
          { nodeId: '3', role: { value: 'button' }, name: { value: 'Run' }, parentId: '1' },
          { nodeId: '4', role: { value: 'switch' }, name: { value: 'Grid' }, parentId: '1' },
        ],
      }),
      'utf8',
    )

    const normal = capture()
    expect(runAxTreeCheck([filePath], normal.io)).toBe(0)
    expect(normal.err).toEqual([])
    const normalText = normal.out.join('\n')
    expect(normalText).toContain('PASS (agent_ready)')
    expect(normalText).toContain('duplicate-sibling-name')
    expect(normalText).toContain('toggle-missing-state')

    const strictRun = capture()
    expect(runAxTreeCheck([filePath, '--strict'], strictRun.io)).toBe(1)
    expect(strictRun.err).toEqual([])
    expect(strictRun.out.join('\n')).toContain(
      'FAIL (fallback_required: toggle-missing-state, duplicate-sibling-name)',
    )
  })

  it('exits 2 when the file/directory is missing, empty, invalid JSON, violates schema, or has invalid flags', () => {
    const missing = capture()
    expect(runAxTreeCheck([path.join(tempDir, 'does-not-exist.json')], missing.io)).toBe(2)
    expect(missing.err.join('\n')).toContain('could not read')

    const emptyDir = capture()
    expect(runAxTreeCheck([tempDir], emptyDir.io)).toBe(2)
    expect(emptyDir.err.join('\n')).toContain('no *.axtree.json files found')

    const badJsonPath = path.join(tempDir, 'bad.json')
    writeFileSync(badJsonPath, '{not valid json', 'utf8')
    const badJson = capture()
    expect(runAxTreeCheck([badJsonPath], badJson.io)).toBe(2)
    expect(badJson.err.join('\n')).toContain('invalid JSON')

    const badSchemaPath = path.join(tempDir, 'bad-schema.json')
    writeFileSync(badSchemaPath, JSON.stringify({ nodes: [{ nodeId: 42 }] }), 'utf8')
    const badSchema = capture()
    expect(runAxTreeCheck([badSchemaPath], badSchema.io)).toBe(2)
    expect(badSchema.err.join('\n')).toContain('Invalid accessibility tree')

    const badOption = capture()
    expect(runAxTreeCheck(['--bogus'], badOption.io)).toBe(2)
    expect(badOption.err.join('\n')).toContain('unknown option')
  })
})
