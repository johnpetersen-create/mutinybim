/** @jest-environment node */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runAxTreeCheck } from '../check-ax-tree'

const SHOWCASE_TOOLBAR_FIXTURE = path.resolve(
  __dirname,
  '../../../packages/bim-editor/__tests__/fixtures/showcase-main-toolbar.axtree.json',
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

  it('exits 0 on the saved Showcase main-toolbar accessibility tree fixture', () => {
    const { out, err, io } = capture()
    const code = runAxTreeCheck([SHOWCASE_TOOLBAR_FIXTURE], io)
    expect(code).toBe(0)
    expect(err).toEqual([])
    expect(out.join('\n')).toContain('[showcase-main-toolbar] PASS (agent-ready)')
  })

  it('supports --json and --screen override', () => {
    const { out, err, io } = capture()
    const code = runAxTreeCheck([SHOWCASE_TOOLBAR_FIXTURE, '--screen', 'custom-toolbar', '--json'], io)
    expect(code).toBe(0)
    expect(err).toEqual([])
    const parsed: unknown = JSON.parse(out.join('\n'))
    expect(parsed).toMatchObject({
      screen: 'custom-toolbar',
      agentReady: true,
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
    expect(text).toContain('FAIL (not agent-ready)')
    expect(text).toContain('unnamed-actionable')
    expect(text).toContain('toolbar "Tools"')
  })

  it('exits 0 when a tree has only warnings (duplicate sibling name, toggle missing state)', () => {
    const filePath = path.join(tempDir, 'warnings-only.axtree.json')
    writeFileSync(
      filePath,
      JSON.stringify({
        nodes: [
          { nodeId: '1', role: { value: 'toolbar' }, name: { value: 'Actions' }, childIds: ['2', '3', '4'] },
          { nodeId: '2', role: { value: 'button' }, name: { value: 'Run' }, parentId: '1' },
          { nodeId: '3', role: { value: 'button' }, name: { value: 'Run' }, parentId: '1' },
          { nodeId: '4', role: { value: 'switch' }, name: { value: 'Grid' }, parentId: '1' },
        ],
      }),
      'utf8',
    )

    const { out, err, io } = capture()
    const code = runAxTreeCheck([filePath], io)
    expect(code).toBe(0)
    expect(err).toEqual([])
    const text = out.join('\n')
    expect(text).toContain('PASS (agent-ready)')
    expect(text).toContain('duplicate-sibling-name')
    expect(text).toContain('toggle-missing-state')
  })

  it('exits 2 when the file is missing, unreadable, invalid JSON, or violates the Zod schema', () => {
    const missing = capture()
    expect(runAxTreeCheck([path.join(tempDir, 'does-not-exist.json')], missing.io)).toBe(2)
    expect(missing.err.join('\n')).toContain('could not read')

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

    const noArgs = capture()
    expect(runAxTreeCheck([], noArgs.io)).toBe(2)
    expect(noArgs.err.join('\n')).toContain('provide at least one')
  })
})
