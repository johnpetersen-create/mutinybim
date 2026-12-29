/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, asRevision, executeCommand, type Command, type ModelState } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { ManageGroupsDialog } from '../src/editor/organization/ManageGroupsDialog'
import { TagStylesDialog } from '../src/editor/organization/TagStylesDialog'

/** A value saved elsewhere (undo, another person) shows in the open dialog, so leaving the box can't save the old one again. */
const run = (model: ModelState, command: Command): ModelState => {
  const result = executeCommand(model, command)
  if (!result.ok) throw new Error(result.error.message)
  return result.model
}
const EMPTY: ModelState = { modelId: 'm', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }

it('a group color changed back elsewhere is not overwritten by leaving the box', () => {
  const blue = run(EMPTY, { type: 'create_group', groupId: 'grp-a', name: 'Phase A', color: '#0000ff' })
  const submit = jest.fn<string | null, [Command, string?]>(() => null)
  const dialog = (model: ModelState) => <ManageGroupsDialog model={model} canEdit blockedReason="" submit={submit} onClose={() => {}} />
  const { rerender } = render(dialog(blue))
  const box = () => screen.getByLabelText('Phase A colour')
  fireEvent.change(box(), { target: { value: '#ff0000' } })
  fireEvent.blur(box())
  expect(submit).toHaveBeenCalledTimes(1)
  rerender(dialog(run(blue, { type: 'update_group', groupId: 'grp-a', color: '#ff0000' })))
  rerender(dialog(blue))
  expect(box()).toHaveValue('#0000ff')
  fireEvent.blur(box())
  // A script can save capitals; the box still reads lowercase.
  rerender(dialog(run(blue, { type: 'update_group', groupId: 'grp-a', color: '#00FF00' })))
  fireEvent.blur(box())
  expect(submit).toHaveBeenCalledTimes(1)
})

it('tag lines saved elsewhere replace the ones shown, and other changes to the style leave typing alone', () => {
  const pipe = run(EMPTY, { type: 'create_tag_style', styleId: 'tst-b', name: 'Pipe', lines: ['{mark}'] })
  const size = run(pipe, { type: 'create_tag_style', styleId: 'tst-a', name: 'Duct', lines: ['{size}'] })
  const submit = jest.fn<string | null, [Command, string?]>(() => null)
  const dialog = (model: ModelState) => (
    <MutinyThemeProvider colorScheme="light"><TagStylesDialog initialStyleId="tst-a" model={model} canEdit blockedReason="" submit={submit} onClose={() => {}} /></MutinyThemeProvider>
  )
  const { rerender } = render(dialog(size))
  const box = () => screen.getByTestId('tag-style-lines')
  fireEvent.change(box(), { target: { value: '{size} new' } })
  const renamed = run(size, { type: 'update_tag_style', styleId: 'tst-a', name: 'Supply duct' })
  rerender(dialog(renamed))
  expect(box()).toHaveValue('{size} new')
  rerender(dialog(run(renamed, { type: 'update_tag_style', styleId: 'tst-a', lines: ['{size} {flow}'] })))
  expect(box()).toHaveValue('{size} {flow}')
  fireEvent.blur(box())
  // The message about refused lines goes when the saved ones are typed back, or others are saved.
  const lines = (...text: string[]) => run(renamed, { type: 'update_tag_style', styleId: 'tst-a', lines: text })
  const refuse = () => {
    submit.mockReturnValueOnce('Nothing answers {foo.bar}.')
    fireEvent.change(box(), { target: { value: '{foo.bar}' } })
    fireEvent.blur(box())
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing answers')
  }
  refuse()
  fireEvent.change(box(), { target: { value: '{size} {flow}' } })
  fireEvent.blur(box())
  expect(screen.queryByRole('alert')).toBeNull()
  refuse()
  rerender(dialog(lines('{mark}')))
  expect(box()).toHaveValue('{mark}')
  rerender(dialog(lines('{size} {flow}')))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(submit).toHaveBeenCalledTimes(2)
  // A script can save a line break inside one line.
  rerender(dialog(run(renamed, { type: 'update_tag_style', styleId: 'tst-a', lines: ['{size}\n {flow}'] })))
  fireEvent.blur(box())
  expect(submit).toHaveBeenCalledTimes(2)
  // It stays when the person opens another style, whose own text is unrelated.
  refuse()
  fireEvent.click(screen.getByTestId('tag-style-tst-b'))
  expect(box()).toHaveValue('{mark}')
  fireEvent.blur(box())
  expect(screen.getByRole('alert')).toHaveTextContent('Nothing answers')
})
