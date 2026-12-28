// @mutinybim-bare-kernel
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { asElementId, commandSchema, DEFAULT_SETTINGS, executeCommand, type ModelState, type Revision } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { CoordinationPane } from '../src/editor/coordination/CoordinationPane'

// jsdom omits CSS.escape. The fixture uses a simple alphanumeric question ID.
beforeAll(() => {
  if (!globalThis.CSS) Object.defineProperty(globalThis, 'CSS', { value: { escape: (id: string) => id }, configurable: true })
})

function fixture() {
  const host = createLocalEditorHost({ authorityUrl: 'http://localhost:3100', token: 'local' })
  const initial: ModelState = { modelId: 'local', revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const level = executeCommand(initial, commandSchema.parse({ type: 'create_level', levelId: 'lvl-1', name: 'Level 1', elevationMm: 0 }))
  if (!level.ok) throw new Error(level.error.message)
  const result = executeCommand(level.model, commandSchema.parse({
    type: 'add_question',
    questions: [{ questionId: 'q1', number: 'RFI-1', text: 'Which finish?', askOf: 'Architect', anchor: { elementIds: ['lvl-1'] } }],
  }))
  if (!result.ok) throw new Error(result.error.message)
  const model = result.model
  const request = () => ({ questionId: asElementId('q1') })
  const pane = (focusRequest: ReturnType<typeof request> | null) => (
    <EditorHostProvider host={host}>
      <CoordinationPane
        projectId="local" modelId={model.modelId} model={model} acceptBlocked="Read only" onSelect={() => {}} onClose={() => {}}
        needs={{ node: <div>Needs body</div>, count: 0 }}
        questions={{ model, projectName: 'Test', canEdit: false, blockedReason: 'Read only', submit: () => null,
          selection: [], selectionLabel: '', focusRequest, onSelect: () => {} }}
      />
    </EditorHostProvider>
  )
  return { pane, request }
}

it('shows the requested question when a link opens the checklist', () => {
  const { pane, request } = fixture()
  render(pane(request()))
  expect(screen.getByTestId('checklist-filter-questions')).toHaveAttribute('data-state', 'on')
  expect(screen.getByTestId('questions-row-toggle')).toHaveAttribute('aria-expanded', 'true')
})

it('keeps a manual tab choice until another pin click, even for the same question', () => {
  const { pane, request } = fixture()
  const { rerender } = render(pane(null))
  expect(screen.getByText('Needs body')).toBeInTheDocument()

  const click = request()
  rerender(pane(click))
  expect(screen.getByTestId('question-thread')).toHaveAttribute('data-question', 'q1')

  fireEvent.click(screen.getByTestId('checklist-filter-needs'))
  rerender(pane(click))
  expect(screen.getByText('Needs body')).toBeInTheDocument()

  rerender(pane(request()))
  expect(screen.getByTestId('question-thread')).toHaveAttribute('data-question', 'q1')
})
