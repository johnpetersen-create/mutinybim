/** @jest-environment jsdom */
// Answers that aren't what the screen reads: each used to reach the screen with a type it didn't have.
import { act, renderHook, waitFor } from '@testing-library/react'
import { asRevision, DEFAULT_SETTINGS, type ModelState } from '@permitzip/bim-kernel'
import { DEFAULT_LINT_CONFIG } from '@permitzip/bim-lint'
import { loadAddOns } from '../src/contracts/building-model/add-ons'
import { jsonAnswer } from '../src/host/local'
import { useCoordinationFrom } from '../src/editor/coordination/use-coordination'
import { underlayLineworkFrom, underlayPageInfoFrom, useUnderlayCandidatesFrom } from '../src/editor/spaces/use-underlays'
import { loadRunSchema } from '../src/editor/ventilation/load-run-answer'
import { createStarterGraphicTitleBlock } from '../src/editor/views-sheets/TitleBlockGraphicDialog'
import { fetchSetStatusFrom, issueSetFrom, printSetFrom } from '../src/editor/views-sheets/drawing-set-client'
import { loadTitleBlocksFrom } from '../src/editor/views-sheets/title-blocks-client'

const model: ModelState = { modelId: 'm', revision: asRevision(1), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
const unused = jest.fn()
let logged: jest.SpyInstance
beforeEach(() => { logged = jest.spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(() => logged.mockRestore())

describe('coordination', () => {
  beforeAll(async () => { await loadAddOns() })
  const server = { settings: DEFAULT_LINT_CONFIG, acceptances: [], linked: [], linkedNote: null, projectName: null }
  const open = (read: unknown, save: unknown = {}) => {
    const port = { read: async () => jsonAnswer(read), save: async () => jsonAnswer(save) }
    return renderHook(() => useCoordinationFrom(port, 'p', 'm', model))
  }

  it('says it could not load when the linked models are missing, instead of checking without them', async () => {
    const { linked: _, ...without } = server
    const { result } = open(without)
    await waitFor(() => expect(result.current.state).toMatchObject({ status: 'error', message: expect.stringContaining("Couldn't load coordination") }))
  })

  it("reads a newer server's extra setting, and refuses a save answer it can't read", async () => {
    const { result } = open({ ...server, settings: { ...DEFAULT_LINT_CONFIG, later: true } }, { settings: { ruleset: 7 } })
    await waitFor(() => expect(result.current.state.status).toBe('ready'))
    await act(async () => { await expect(result.current.saveSettings(DEFAULT_LINT_CONFIG)).rejects.toThrow("Couldn't save this to coordination") })
    expect(result.current.config.ruleset).toBe(DEFAULT_LINT_CONFIG.ruleset)
  })
})

describe('underlays', () => {
  const port = (body: unknown) => ({ candidates: async () => jsonAnswer(body), pageInfo: async () => jsonAnswer(body), linework: async () => jsonAnswer(body) })

  it('refuses drawings, a page and linework it cannot read', async () => {
    const list = port({ files: [{ name: 'A-101.pdf' }] })
    const { result } = renderHook(() => useUnderlayCandidatesFrom(list, 'p', true))
    await waitFor(() => expect(result.current.files).toMatchObject({ state: 'error', message: expect.stringContaining('The drawings list didn’t load') }))
    await expect(underlayPageInfoFrom(port({ fileId: 'f', width: '612' }), 'p', 'f', 1)).rejects.toThrow('The drawing page didn’t load')
    await expect(underlayLineworkFrom(port({ segments: [[0, 0, 1, null]] }), '/bad')).rejects.toThrow('The drawing linework didn’t load')
  })

  it('reads good linework', async () => {
    await expect(underlayLineworkFrom(port({ segments: [[0, 0, 1, 2]] }), '/good')).resolves.toEqual([[0, 0, 1, 2]])
  })
})

describe('drawing sets', () => {
  const port = (body: unknown) => ({ status: async () => jsonAnswer(body), print: async () => jsonAnswer(body), issue: async () => jsonAnswer(body) })

  it('never shows a print, issue or check it could not read as done', async () => {
    await expect(printSetFrom(port({ status: 'printed' }), 'p', 'm', {})).rejects.toThrow('Reload the page and check the set')
    await expect(issueSetFrom(port({ status: 'issued', message: 'Done' }), 'p', 'm', { name: 'Bid', expectedRevision: 1 })).rejects.toThrow('Reload the page and check the set')
    await expect(fetchSetStatusFrom(port({ check: { status: 'ready' }, history: { issues: [], lastPrint: null } }), 'p', 'm')).rejects.toThrow("couldn't be read")
  })

  it('still passes on a refusal in its own words', async () => {
    await expect(printSetFrom(port({ status: 'refused', message: 'The sheets changed.' }), 'p', 'm', {})).resolves.toMatchObject({ message: 'The sheets changed.' })
  })
})

it('title blocks: a row the Settings list would crash on is refused, and a real one is read', async () => {
  const definition = createStarterGraphicTitleBlock('bottom')
  const list = (def: object) => ({ list: async () => jsonAnswer({ choices: [{ id: 'a', name: 'A', paperName: 'ARCH D', row: { id: 'a', revision: 1, name: 'A', definition: def }, isDefault: true }], defaultId: 'a', canWrite: true }), makeDefault: unused })
  await expect(loadTitleBlocksFrom(list(definition) as never)).resolves.toMatchObject({ choices: [{ row: { definition } }] })
  const { slots: _, ...noSlots } = definition
  await expect(loadTitleBlocksFrom(list(noSlots) as never)).rejects.toThrow("Couldn't load the title blocks")
})

it('thermal loads: a space with no id is refused, and an unreported load is kept as unreported', () => {
  expect(loadRunSchema.safeParse({ mode: 'http_worker', result: { spaces: [{ coolingTotalW: 1 }] } }).success).toBe(false)
  expect(loadRunSchema.parse({ result: { spaces: [{ spaceId: 'a', coolingLatentW: null }] } }).result?.spaces?.[0]?.coolingLatentW).toBeNull()
})
