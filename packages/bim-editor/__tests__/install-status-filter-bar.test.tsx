/** @jest-environment jsdom */
/**
 * Manage, then Colour by installed status (#2291): a bar over the live model
 * colours each staged or recorded element by what site recorded on a day,
 * with the theme's status colours in light and dark, and a legend counting
 * each class. Closing it clears the colours. It changes no model value.
 *
 * Fails on the old editor: there was no installed-status filter.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { DEFAULT_SETTINGS, asRevision, planCommit, withUpgradePolicy, type Command, type ModelState } from '@permitzip/bim-kernel'
import type { ElementTint } from '@permitzip/bim-viewer-3d'
import { MutinyThemeProvider, mutinyDarkTheme, mutinyDefaultTheme } from '@permitzip/bim-ui'
import { InstallStatusFilterBar, installFilterSwatch } from '../src/editor/construction/InstallStatusFilterBar'
import { InstallStatusFilterSection } from '../src/editor/views-sheets/InstallStatusFilterSection'

function recorded(): ModelState {
  let head: ModelState = { modelId: 'status-filter-bar', revision: asRevision(0), elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: 'metric' } }
  const commit = (command: Command) => {
    const decided = withUpgradePolicy(() => true, () =>
      planCommit(head, [], { idempotencyKey: `bar-${head.revision}`, baseRevision: head.revision, actor: { id: 'editor', name: 'Editor', kind: 'human' }, command }, () => '2027-01-01T00:00:00.000Z'))
    if (!decided.ok) throw new Error(decided.error.message)
    head = decided.model
  }
  commit({ type: 'create_level', levelId: 'L1', name: 'L1', elevationMm: 0 })
  for (const [id, y] of [['w-a', 0], ['w-b', 3000], ['w-c', 6000], ['w-loose', 9000]] as const) {
    commit({ type: 'create_element', elementId: id, kind: 'wall', levelId: 'L1', placement: { kind: 'line', start: { x: 0, y }, end: { x: 6000, y } } })
  }
  commit({ type: 'add_construction_stage', stageId: 'st-shell', name: 'Shell', plannedStart: '2027-03-01', plannedFinish: '2027-04-15' })
  commit({ type: 'set_construction_stage', elementIds: ['w-a', 'w-b', 'w-c'], stageId: 'st-shell' })
  commit({ type: 'set_install_status', elementIds: ['w-a'], status: 'installed', on: '2027-03-10' } as Command)
  commit({ type: 'set_install_status', elementIds: ['w-a'], status: 'inspected', on: '2027-03-20' } as Command)
  commit({ type: 'set_install_status', elementIds: ['w-b'], status: 'installed', on: '2027-04-01' } as Command)
  return head
}

function Harness({ model, start, onTints, onClose = () => {} }: { model: ModelState; start: string; onTints: (t: readonly ElementTint[] | null) => void; onClose?: () => void }) {
  const [on, setOn] = useState(start)
  const [open, setOpen] = useState(true)
  return open ? <InstallStatusFilterBar model={model} on={on} onDate={setOn} rightInset={0} onTints={onTints} onClose={() => { setOpen(false); onClose() }} /> : null
}

const count = (cls: string) => screen.getByTestId(`install-status-filter-${cls}`).textContent

test.each(['light', 'dark'] as const)('colours the live model by recorded status in %s, with a legend in the theme, and clears on close', (colorScheme) => {
  const model = recorded()
  const before = JSON.stringify(model)
  const theme = colorScheme === 'dark' ? mutinyDarkTheme : mutinyDefaultTheme
  const tints: (readonly ElementTint[] | null)[] = []
  render(<MutinyThemeProvider colorScheme={colorScheme}><Harness model={model} start="2027-04-20" onTints={(t) => tints.push(t)} /></MutinyThemeProvider>)

  const region = screen.getByRole('region', { name: 'Colour by installed status' })
  const themed = region.closest<HTMLElement>('[data-mutiny-root]')
  expect(themed?.style.getPropertyValue('--mutiny-viewer-status-late')).toBe(theme.viewer.statusLate)
  expect(installFilterSwatch('late')).toBe('var(--mutiny-viewer-status-late)')

  // After the shell's planned finish: w-a inspected, w-b installed, w-c late; w-loose is in no stage and has no record.
  expect(count('inspected')).toContain('1')
  expect(count('installed')).toContain('1')
  expect(count('late')).toContain('1')
  expect(screen.queryByTestId('install-status-filter-unreadable')).toBeNull()
  const shown = tints.at(-1)
  expect(shown?.map((t) => [t.color, [...t.ids]])).toEqual([
    [theme.viewer.statusInspected, ['w-a']],
    [theme.viewer.statusInstalled, ['w-b']],
    [theme.viewer.statusLate, ['w-c']],
  ])

  // Before the finish nothing is late, and w-b's install isn't recorded yet.
  fireEvent.change(screen.getByLabelText('Installed as of'), { target: { value: '2027-03-25' } })
  expect(tints.at(-1)?.map((t) => [t.color, [...t.ids]])).toEqual([
    [theme.viewer.statusInspected, ['w-a']],
    [theme.viewer.statusNotStarted, ['w-b', 'w-c']],
  ])

  // A date being typed clears the colours and says why.
  fireEvent.change(screen.getByLabelText('Installed as of'), { target: { value: '' } })
  expect(tints.at(-1)).toBeNull()
  expect(screen.getByRole('alert').textContent).toMatch(/Pick a date/)

  fireEvent.click(screen.getByTestId('install-status-filter-close'))
  expect(tints.at(-1)).toBeNull()
  expect(JSON.stringify(model)).toBe(before)
})

test('says how to start when nothing is staged or recorded', () => {
  const empty: ModelState = { modelId: 'empty', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  render(<MutinyThemeProvider colorScheme="light"><Harness model={empty} start="2027-04-20" onTints={() => {}} /></MutinyThemeProvider>)
  expect(screen.getByRole('region', { name: 'Colour by installed status' }).textContent).toMatch(/No element is in a construction stage/)
})

test('offers Save to view and Clear from view on a saved view and supports ViewProperties InstallStatusFilterSection', () => {
  const model = recorded()
  const savedCalls: unknown[] = []
  render(
    <MutinyThemeProvider colorScheme="light">
      <InstallStatusFilterBar
        model={model}
        on="2027-04-20"
        onDate={() => {}}
        rightInset={0}
        onTints={() => {}}
        onClose={() => {}}
        savedView={{ id: 'v-1', name: 'Status Plan', filter: null }}
        canSaveToView
        onSaveToView={(next) => savedCalls.push(next)}
      />
    </MutinyThemeProvider>,
  )
  fireEvent.click(screen.getByTestId('install-status-filter-save-view'))
  expect(savedCalls).toEqual([{ on: '2027-04-20', hatch: true }])

  const sectionCalls: unknown[] = []
  const { rerender } = render(
    <MutinyThemeProvider colorScheme="dark">
      <InstallStatusFilterSection
        value={undefined}
        defaultDate="2027-04-20"
        canEdit
        onChange={(next, label) => sectionCalls.push([next, label])}
      />
    </MutinyThemeProvider>,
  )
  fireEvent.click(screen.getByTestId('vp-install-status-enabled'))
  expect(sectionCalls.at(-1)).toEqual([{ on: '2027-04-20', hatch: true }, 'enable installed-status filter'])

  rerender(
    <MutinyThemeProvider colorScheme="dark">
      <InstallStatusFilterSection
        value={{ on: '2027-04-20', hatch: true }}
        defaultDate="2027-04-20"
        canEdit
        onChange={(next, label) => sectionCalls.push([next, label])}
      />
    </MutinyThemeProvider>,
  )
  expect(screen.getByTestId('vp-install-status-classes').textContent).toContain('Crosshatch (45° / -45°)')
  fireEvent.click(screen.getByTestId('vp-install-status-hatch'))
  expect(sectionCalls.at(-1)).toEqual([{ on: '2027-04-20', hatch: false }, 'disable status print hatches'])
  fireEvent.click(screen.getByTestId('vp-install-status-clear'))
  expect(sectionCalls.at(-1)).toEqual([null, 'clear installed-status filter'])
})
