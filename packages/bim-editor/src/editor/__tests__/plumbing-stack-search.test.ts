/** @jest-environment jsdom */
import { STACK_SYSTEM_KINDS } from '@permitzip/bim-pack-plumbing'
import { plumbingTab, waitingRibbon } from '../plumbing/plumbing-tab'
import { toolSearchScore } from '../ribbon/ToolSearchList'
import { searchEntries } from '../ribbon/types'

it.each([...STACK_SYSTEM_KINDS, 'CD', 'waste'])('finds Stacks by the exact phrase "%s stack" without a selection', (kind) => {
  const run = jest.fn()
  const tab = plumbingTab({ ...waitingRibbon('Loading'), stacks: { run, blocked: null } }, { id: 'select', label: 'Select', commands: [] })
  const exact = searchEntries([tab]).filter(({ path, command }) =>
    toolSearchScore(path, kind + ' stack', [command.label, ...(command.keywords ?? []), command.description]) === 1)
  expect(exact.map((e) => e.command.id)).toEqual(['stacks'])
  const chosen = exact[0]!.command
  expect(chosen.disabledReason).toBeNull()
  chosen.run?.()
  expect(run).toHaveBeenCalledTimes(1)
})
