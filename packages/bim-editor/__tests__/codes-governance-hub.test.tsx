/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import type { SubmitCommand } from '../src/editor/views-sheets/types'
import { CodesGovernanceHubSection } from '../src/editor/hub/CodesGovernanceHubSection'

const REFUSAL = "That rule can't be stored."
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const title = () => screen.getByPlaceholderText(/^Title/)

function typeReference(answers: (string | null)[]) {
  const submit = jest.fn<ReturnType<SubmitCommand>, Parameters<SubmitCommand>>(() => answers.shift() ?? null)
  render(
    <CodesGovernanceHubSection
      model={null} codes={[]} responsibilities={[]} responsibilitiesState={{ status: 'ready', refreshing: false }} onReloadResponsibilities={() => {}}
      selectedElementIds={[]} canEdit onSubmitCommand={submit} onOpenDialog={() => {}} onShowInModel={() => {}} onFocusRecord={() => {}}
    />,
  )
  click('Add Code Reference')
  fireEvent.change(screen.getByPlaceholderText(/^Section/), { target: { value: '1010.1' } })
  fireEvent.change(title(), { target: { value: 'Door clearance' } })
  fireEvent.change(screen.getByPlaceholderText(/^Summarize/), { target: { value: 'Keep the landing clear.' } })
  click('Save Code Reference')
  return submit
}

it('keeps a refused code reference and its reason until it saves', () => {
  const submit = typeReference([REFUSAL, null])
  expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL)
  expect(title()).toHaveValue('Door clearance')

  click('Save Code Reference')
  expect(submit).toHaveBeenCalledTimes(2)
  expect(submit.mock.calls[1]?.[0]).toMatchObject({ type: 'add_local_rule', rule: { title: 'Door clearance', summary: 'Keep the landing clear.' } })
  expect(screen.queryByTestId('gov-add-code-ref-form')).not.toBeInTheDocument()

  click('Add Code Reference')
  expect(title()).toHaveValue('')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it.each(['Cancel', 'Add Code Reference'])('drops the old reason, not the text, after closing with %s', (close) => {
  typeReference([REFUSAL])
  click(close)
  click('Add Code Reference')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(title()).toHaveValue('Door clearance')
})
