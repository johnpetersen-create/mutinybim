import { createElement } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { asRevision, branchModelId, commandSchema, DEFAULT_SETTINGS, planCommit, type ModelState } from '@permitzip/bim-kernel'
import { historyRouter } from '@permitzip/bim-editor/host/local'
import { Reviews, type ActiveCopy, type ReviewComparisonSession } from '../client/Reviews'

const main = '/m/sample'
const review = { title: 'Lobby lighting', firm: 'Example Studio', summary: 'Verify <strong>clearance</strong> at the desk.', revision: 8 }
const originalFetch = globalThis.fetch
function reviews(activeCopy?: ActiveCopy) {
  return createElement(Reviews, { activeCopy, router: historyRouter, modelId: 'sample', modelName: 'Community Hall', userId: 'reader', onOpen: () => {} })
}
function open() {
  fireEvent.click(screen.getByRole('button', { name: 'Reviews' }))
}
function reply(rows: unknown[], status = 200) {
  return { ok: status === 200, status, json: async () => ({ reviews: rows }) } as Response
}

afterEach(() => {
  globalThis.fetch = originalFetch
  historyRouter.replace('/')
})

test('shared reviews dock beside the editor without blocking it and return focus on Escape', async () => {
  historyRouter.replace(main)
  globalThis.fetch = jest.fn().mockResolvedValue(reply([]))
  const dock = document.createElement('div')
  document.body.append(dock)
  try {
    render(createElement(Reviews, { ...reviews().props, dock }))
    await act(async () => open())
    const panel = screen.getByRole('complementary', { name: 'Shared reviews' })
    const trigger = screen.getByRole('button', { name: 'Reviews' })
    expect(dock).toContainElement(panel)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Shared reviews' })).toHaveFocus()
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    fireEvent.keyDown(panel, { key: 'Escape' })
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(panel).not.toBeInTheDocument()
  } finally {
    dock.remove()
  }
})

test('only the open panel reads reviews, scoped to the person and current copy, and a denied refresh clears them', async () => {
  historyRouter.replace(main + '?branch=option-2')
  const request = jest.fn().mockResolvedValueOnce(reply([review])).mockResolvedValueOnce(reply([review], 404))
  globalThis.fetch = request
  render(reviews())
  expect(request).not.toHaveBeenCalled()
  open()
  expect(await screen.findByText(review.summary)).toBeVisible()
  expect(screen.getByText('Revision 8')).toBeVisible()
  expect(screen.getByText(review.firm)).toBeVisible()
  expect(request).toHaveBeenCalledWith('/api/hosted/models/sample/reviews?branch=option-2', expect.objectContaining({
    credentials: 'same-origin', cache: 'no-store', headers: expect.objectContaining({ 'X-Review-User': 'reader' }),
  }))
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(screen.queryByText(review.title)).toBeNull()
  expect(await screen.findByRole('alert')).toHaveTextContent('Check your access')
  expect(request).toHaveBeenCalledTimes(2)
})

test('the panel names only a matching connected copy and drops the name on disconnect or navigation', async () => {
  const active = { branchId: 'private-west', name: 'West lobby option' }
  historyRouter.replace(main + '?branch=private-west&name=Forged')
  const request = jest.fn().mockResolvedValue(reply([]))
  globalThis.fetch = request
  const { rerender } = render(reviews())
  await act(async () => open())
  const panel = screen.getByRole('complementary')
  expect(panel).toHaveAccessibleDescription('Community Hall · Current copy')
  rerender(reviews(active))
  expect(panel).toHaveAccessibleDescription('Community Hall · Copy · West lobby option')
  expect(panel).not.toHaveTextContent(/private-west|Forged/)
  rerender(reviews(null))
  expect(panel).toHaveAccessibleDescription('Community Hall · Current copy')
  rerender(reviews(active))
  act(() => historyRouter.replace(main + '?branch=east'))
  expect(screen.queryByRole('complementary')).toBeNull()
  await act(async () => open())
  expect(screen.getByRole('complementary')).toHaveAccessibleDescription('Community Hall · Current copy')
  expect(screen.queryByText(/West lobby/)).toBeNull()
  act(() => historyRouter.replace(main))
  await act(async () => open())
  expect(screen.getByRole('complementary')).toHaveAccessibleDescription('Community Hall · Main')
  expect(request).toHaveBeenCalledTimes(3)
})

test('a copy named after an identifier or Main keeps a generic copy label', async () => {
  historyRouter.replace(main + '?branch=option-west')
  globalThis.fetch = jest.fn().mockResolvedValue(reply([]))
  const { rerender } = render(reviews())
  await act(async () => open())
  for (const name of ['option-west', 'Main', '7d5df3cc', '12345678-1234-1234-1234-123456789012', '  ']) {
    rerender(reviews({ branchId: 'option-west', name }))
    expect(screen.getByRole('complementary')).toHaveAccessibleDescription('Community Hall · Current copy')
  }
})

test('switching copies aborts the prior read and a late reply cannot appear on Main', async () => {
  historyRouter.replace(main + '?branch=west')
  let finish!: (response: Response) => void
  const request = jest.fn().mockReturnValueOnce(new Promise<Response>((resolve) => { finish = resolve })).mockResolvedValueOnce(reply([]))
  globalThis.fetch = request
  render(reviews())
  open()
  act(() => historyRouter.replace(main + '?view=plan'))
  expect(request.mock.calls[0][1].signal.aborted).toBe(true)
  expect(screen.queryByRole('complementary')).toBeNull()
  open()
  expect(await screen.findByText('No incoming reviews.')).toBeVisible()
  expect(request.mock.calls[1][0]).toBe('/api/hosted/models/sample/reviews')
  await act(async () => { finish(reply([review])) })
  expect(screen.queryByText(review.title)).toBeNull()
})

test('a malformed copy, ambiguous copy or different model never silently reads Main', () => {
  const request = jest.fn()
  globalThis.fetch = request
  historyRouter.replace(main + '?branch=west%2Feast')
  render(reviews())
  for (const target of [main + '?branch=', main + '?branch=west&branch=east', '/m/other']) {
    expect(screen.queryByRole('button', { name: 'Reviews' })).toBeNull()
    act(() => historyRouter.replace(target))
  }
  expect(screen.queryByRole('button', { name: 'Reviews' })).toBeNull()
  expect(request).not.toHaveBeenCalled()
})

test('malformed rows and raw identifiers are never displayed', async () => {
  historyRouter.replace(main)
  const id = '12345678-1234-1234-1234-123456789012'
  globalThis.fetch = jest.fn().mockResolvedValue(reply([review, { ...review, firm: id }]))
  render(reviews())
  open()
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded')
  expect(screen.queryByText(id)).toBeNull()
  expect(screen.queryByText(review.title)).toBeNull()
})

test('leaving the page discards displayed reviews before a restored page can be reused', async () => {
  historyRouter.replace(main)
  globalThis.fetch = jest.fn().mockResolvedValueOnce(reply([review])).mockResolvedValueOnce(reply([], 401))
  render(reviews())
  open()
  expect(await screen.findByText(review.title)).toBeVisible()
  fireEvent(window, new Event('pagehide'))
  expect(screen.queryByRole('complementary')).toBeNull()
  open()
  expect(await screen.findByRole('alert')).toHaveTextContent('Sign in again')
  expect(screen.queryByText(review.title)).toBeNull()
})

test('same-title cards open exactly the selected sheet and discard it on a denied reread', async () => {
  historyRouter.replace(main + '?branch=west')
  const context = { selected: 'here', choices: [{ key: 'here', name: 'Studio' }], version: 'current' }
  const first = { ...review, detailKey: 'first-card', firm: 'West Studio', summary: 'Wide area. '.repeat(30) }
  const second = { ...review, detailKey: 'second-card', summary: 'Check the desk.' }
  const detail = {
    detailKey: second.detailKey, revision: review.revision, sheet: { name: review.title, width: 1000, height: 600 },
    markups: [{ shape: 'rect', x1: 400, x2: 100, y1: 60, y2: 160 }, { shape: 'line', x1: 0, x2: 500, y1: 50, y2: 0 }],
  }
  const request = jest.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ context, reviews: [first, second] }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ context, reviews: [second], detail }) })
    .mockResolvedValueOnce(reply([], 403))
  globalThis.fetch = request
  render(reviews())
  open()
  const west = await screen.findByRole('button', { name: 'Open review for Lobby lighting · West Studio' })
  expect(west.getAttribute('aria-description')).toHaveLength(120)
  const button = screen.getByRole('button', { name: 'Open review for Lobby lighting · Example Studio' })
  expect(button).toHaveAttribute('aria-description', second.summary)
  expect(button).toHaveTextContent('Open review')
  fireEvent.click(button)
  const sheet = await screen.findByRole('img', { name: 'Lobby lighting, 2 shared marks' })
  expect(screen.getAllByText(review.title)).toHaveLength(1)
  expect(sheet.querySelector('rect')).toHaveAttribute('width', '300')
  expect(sheet.querySelector('line')).toHaveAttribute('x2', '500')
  expect(screen.getByRole('complementary')).not.toHaveTextContent(/first-card|second-card/)
  expect(request.mock.calls[1][0]).toBe('/api/hosted/models/sample/reviews/detail?branch=west')
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ detailKey: second.detailKey, revision: 8, version: 'current' })
  fireEvent.click(screen.getByRole('button', { name: 'Back to reviews' }))
  expect(screen.queryByRole('img')).toBeNull()
  expect(await screen.findByRole('alert')).toHaveTextContent('Check your access')
  expect(screen.queryByText(second.summary)).toBeNull()
})

function liveCard() {
  const context = { selected: 'here', choices: [{ key: 'here', name: 'Studio' }], version: 'current' }
  const card = { ...review, detailKey: 'selected' }
  const detail = {
    detailKey: card.detailKey, revision: card.revision, sheet: { name: 'Lobby plan', width: 1000, height: 600 },
    markups: [{ shape: 'rect', x1: 400, x2: 100, y1: 60, y2: 160 }],
  }
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const cancel = jest.fn()
  const body = new ReadableStream<Uint8Array>({ start(c) { stream = c }, cancel })
  const request = jest.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ context, reviews: [card], watch: true }) })
    .mockResolvedValueOnce({ status: 200, headers: { get: () => 'application/octet-stream' }, body })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ context, reviews: [card], detail }) })
  globalThis.fetch = request
  historyRouter.replace(main + '?branch=west')
  render(reviews())
  open()
  return { stream, request, cancel }
}

test('shared sheet waits for access and clears marks and text on stream loss', async () => {
  const { stream, request } = liveCard()
  fireEvent.click(await screen.findByRole('button', { name: /Open review for/ }))
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[1][0]).toBe('/api/hosted/models/sample/reviews/watch?branch=west')
  expect(request.mock.calls[1][1]).toMatchObject({ method: 'POST', credentials: 'same-origin', redirect: 'error' })
  expect(screen.queryByText(review.summary)).toBeNull()
  await act(async () => stream.enqueue(Uint8Array.of(1)))
  expect(await screen.findByRole('img')).toBeVisible()
  expect(request.mock.calls[2][1].body).toEqual(request.mock.calls[1][1].body)
  await act(async () => stream.enqueue(Uint8Array.of(1)))
  expect(request).toHaveBeenCalledTimes(3)
  await act(async () => stream.close())
  expect(await screen.findByRole('alert')).toHaveTextContent('Shared sheet closed')
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.queryByText(review.summary)).toBeNull()
  expect(request.mock.calls[2][1].signal.aborted).toBe(true)
})

test('invalid first pulse refuses the sheet without fetching it', async () => {
  const { stream, request, cancel } = liveCard()
  fireEvent.click(await screen.findByRole('button', { name: /Open review for/ }))
  await act(async () => stream.enqueue(Uint8Array.of(1, 0)))
  expect(await screen.findByRole('alert')).toHaveTextContent('Shared sheet closed')
  expect(request).toHaveBeenCalledTimes(2)
  expect(cancel).toHaveBeenCalled()
})

test('leaving a shared sheet cancels its live connection', async () => {
  const { stream, request, cancel } = liveCard()
  fireEvent.click(await screen.findByRole('button', { name: /Open review for/ }))
  await act(async () => stream.enqueue(Uint8Array.of(1)))
  expect(await screen.findByRole('img')).toBeVisible()
  act(() => historyRouter.replace(main))
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(request.mock.calls[1][1].signal.aborted).toBe(true)
  expect(cancel).toHaveBeenCalled()
})

test('a late sheet reply cannot restore content after live access ends', async () => {
  const { stream, request } = liveCard()
  let complete!: () => void
  const pending = new Promise<void>(resolve => { complete = resolve })
  const fetch = globalThis.fetch
  globalThis.fetch = async (...args) => {
    const response = await fetch(...args)
    if (String(args[0]).includes('/detail?')) await pending
    return response
  }
  fireEvent.click(await screen.findByRole('button', { name: /Open review for/ }))
  await act(async () => stream.enqueue(Uint8Array.of(1)))
  expect(request).toHaveBeenCalledTimes(3)
  await act(async () => stream.close())
  expect(await screen.findByRole('alert')).toHaveTextContent('Shared sheet closed')
  await act(async () => complete())
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.queryByText(review.summary)).toBeNull()
})

const choices = [{ name: 'Studio', key: 'one' }, { name: 'Workshop', key: 'two' }]
const activeList = {
  watch: true, context: { selected: 'one', choices, version: 'active' },
  revision: review.revision, listKey: 'B'.repeat(43), reviews: [],
}
const summaries = [review, { ...review, title: 'Exterior lighting', detailKey: 'exterior' }]
function result(body: unknown) { return { ok: true, json: async () => body } }
function listStream() {
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const cancel = jest.fn()
  const body = new ReadableStream<Uint8Array>({ start(c) { stream = c }, cancel })
  return { stream, cancel, response: { status: 200, headers: { get: () => 'application/octet-stream' }, body } }
}

test('one list connection gates every summary, clears them on idle withdrawal and never reuses them', async () => {
  const { stream, response } = listStream()
  const request = jest.fn()
    .mockResolvedValueOnce(result(activeList))
    .mockResolvedValueOnce(response)
    .mockResolvedValueOnce(result({ ...activeList, reviews: summaries }))
    .mockResolvedValueOnce(reply([], 403))
  globalThis.fetch = request
  historyRouter.replace(main + '?branch=west')
  render(reviews())
  await act(async () => open())
  expect(request).toHaveBeenCalledTimes(2)
  expect(screen.queryByText(review.title)).toBeNull()
  expect(screen.queryByText('No incoming reviews.')).toBeNull()
  expect(request.mock.calls[1][0]).toBe('/api/hosted/models/sample/reviews/watch?branch=west')
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ version: 'active', revision: 8, listKey: activeList.listKey })
  await act(async () => stream.enqueue(Uint8Array.of(1)))
  expect(await screen.findByText(review.title)).toBeVisible()
  expect(screen.getByText('Exterior lighting')).toBeVisible()
  expect(request.mock.calls[2][0]).toBe('/api/hosted/models/sample/reviews/list?branch=west')
  expect(request.mock.calls[2][1].body).toEqual(request.mock.calls[1][1].body)
  await act(async () => stream.enqueue(Uint8Array.of(1)))
  expect(request).toHaveBeenCalledTimes(3)
  await act(async () => stream.close())
  expect(await screen.findByRole('alert')).toHaveTextContent('Shared reviews closed')
  expect(screen.queryByText(review.title)).toBeNull()
  expect(screen.queryByText('Exterior lighting')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Check your access')
  expect(screen.queryByText(review.title)).toBeNull()
})

test('switching firms cancels list access and denies a mismatched snapshot', async () => {
  const a = listStream(), b = listStream()
  const switched = { ...activeList, context: { selected: 'two', choices, version: 'next' }, listKey: 'C'.repeat(43) }
  const request = jest.fn()
    .mockResolvedValueOnce(result(activeList))
    .mockResolvedValueOnce(a.response)
    .mockResolvedValueOnce(result({ ...activeList, reviews: summaries }))
    .mockResolvedValueOnce(result(switched))
    .mockResolvedValueOnce(b.response)
    .mockResolvedValueOnce(result({ ...switched, listKey: activeList.listKey, reviews: summaries }))
  globalThis.fetch = request
  historyRouter.replace(main)
  render(reviews())
  await act(async () => open())
  await act(async () => a.stream.enqueue(Uint8Array.of(1)))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Switch to Workshop' })) })
  expect(a.cancel).toHaveBeenCalled()
  expect(screen.queryByText(review.title)).toBeNull()
  expect(JSON.parse(request.mock.calls[4][1].body)).toEqual({ version: 'next', revision: 8, listKey: switched.listKey })
  await act(async () => b.stream.enqueue(Uint8Array.of(1)))
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded')
  expect(b.cancel).toHaveBeenCalled()
  expect(screen.queryByText(review.title)).toBeNull()
})

test('opening a sheet replaces the list watch and Back requires a new list pulse', async () => {
  const first = listStream(), sheet = listStream(), again = listStream()
  const detail = {
    detailKey: 'exterior', revision: 8, sheet: { name: 'Entrance', width: 1000, height: 600 },
    markups: [{ shape: 'line', x1: 0, x2: 100, y1: 60, y2: 160 }],
  }
  const request = jest.fn()
    .mockResolvedValueOnce(result(activeList))
    .mockResolvedValueOnce(first.response)
    .mockResolvedValueOnce(result({ ...activeList, reviews: summaries }))
    .mockResolvedValueOnce(sheet.response)
    .mockResolvedValueOnce(result({ context: activeList.context, reviews: [summaries[1]], detail }))
    .mockResolvedValueOnce(result(activeList))
    .mockResolvedValueOnce(again.response)
    .mockResolvedValueOnce(result({ ...activeList, reviews: summaries }))
  globalThis.fetch = request
  historyRouter.replace(main)
  render(reviews())
  await act(async () => open())
  await act(async () => first.stream.enqueue(Uint8Array.of(1)))
  fireEvent.click(await screen.findByRole('button', { name: /Open review for/ }))
  expect(first.cancel).toHaveBeenCalled()
  expect(screen.queryByText(review.title)).toBeNull()
  await act(async () => sheet.stream.enqueue(Uint8Array.of(1)))
  expect(await screen.findByRole('img')).toBeVisible()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back to reviews' })) })
  expect(sheet.cancel).toHaveBeenCalled()
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.queryByText(review.title)).toBeNull()
  await act(async () => again.stream.enqueue(Uint8Array.of(1)))
  expect(await screen.findByText(review.title)).toBeVisible()
  fireEvent(window, new Event('pagehide'))
  expect(again.cancel).toHaveBeenCalled()
})

const proposal = { summary: 'Move the desk east.', markups: [{ shape: 'line', x1: 500, y1: 300, x2: 510, y2: 300 }] }
const confirmation = 'P'.repeat(43)
const offer = { proposal, confirmation }
const token = { revision: 8, detailKey: 'selected', version: 'active' }
function clickButton(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}
const comparison = { title: 'Native equipment option', summary: 'Inspect the actual room.', changes: [{ id: 'unit-b',
  label: 'Standby unit B', rationale: 'Review service access.', after: { kind: 'part', typeId: 'catalog:type', levelId: 'L1',
    position: { x: 1, y: 2 }, offsetMm: 0, rotationDeg: 0, mark: 'B', values: { serves: 'Room' } } }] }
const noneSaved = result({ alternative: null })
const live = { watch: true, alternatives: true }
/** Answer the four requests that list the reviews and open one: the list, its watch, the sheet and any saved alternative. */
function queueSheet(request: jest.Mock, { read = noneSaved, flags = live, comparison }: {
  read?: unknown; flags?: typeof live; comparison?: unknown
} = {}) {
  const { stream, response } = listStream()
  const { detailKey, revision, version } = token
  const context = { ...activeList.context, version }
  const card = { ...review, firm: 'Studio', detailKey, revision }
  const detail = {
    detailKey, revision, sheet: { name: 'Entry plan', width: 1000, height: 600,
      ...(comparison ? { referenceSheetId: 'entry', height: 666 } : {}) },
    markups: [{ shape: 'rect', x1: 400, x2: 100, y1: 60, y2: 160 }], ...(comparison ? { comparison } : {}),
  }
  request
    .mockResolvedValueOnce(result({ context, reviews: [card], watch: true }))
    .mockResolvedValueOnce(response)
    .mockResolvedValueOnce(result({ context, reviews: [card], detail, ...flags }))
    .mockResolvedValueOnce(read)
  return stream
}
async function openInvited(read: unknown = noneSaved, flags = live) {
  const request = jest.fn()
  const stream = queueSheet(request, { read, flags })
  globalThis.fetch = request
  historyRouter.replace(main + '?branch=west')
  render(reviews())
  await act(async () => open())
  fireEvent.click(await screen.findByRole('button', { name: /Open review for/ }))
  await act(async () => stream.enqueue(Uint8Array.of(1)))
  expect(await screen.findByRole('img')).toBeVisible()
  return { stream, request }
}
function sketchLine() {
  clickButton('Propose an alternative')
  fireEvent.change(screen.getByRole('textbox', { name: 'Alternative summary' }), { target: { value: proposal.summary } })
  const sketch = screen.getByRole('button', { name: 'Sketch your alternative' })
  fireEvent.keyDown(sketch, { key: 'Enter' })
  fireEvent.keyDown(sketch, { key: 'ArrowRight', shiftKey: true })
  fireEvent.keyDown(sketch, { key: 'Enter' })
}

test('keyboard commands in the alternative sketch and actions stay out of the model editor', async () => {
  await openInvited()
  sketchLine()
  const sketch = screen.getByRole('button', { name: 'Sketch your alternative' })
  const undoMark = screen.getByRole('button', { name: 'Undo last mark' })
  const editorShortcut = jest.fn()
  window.addEventListener('keydown', editorShortcut)
  try {
    sketch.focus()
    fireEvent.keyDown(sketch, { key: 'z', ctrlKey: true })
    fireEvent.keyDown(sketch, { key: 'y', ctrlKey: true })
    fireEvent.keyDown(sketch, { key: 'v', metaKey: true })
    undoMark.focus()
    fireEvent.keyDown(undoMark, { key: 'Delete' })
    expect(editorShortcut).not.toHaveBeenCalled()
    expect(sketch.querySelector('line')).toHaveAttribute('x2', '510')
    fireEvent.click(undoMark)
    expect(sketch.querySelector('line')).toBeNull()
  } finally {
    window.removeEventListener('keydown', editorShortcut)
  }
})

test('alternatives use the watched copy, compare geometry and require a fresh confirmation after editing', async () => {
  const { request } = await openInvited()
  expect(request.mock.calls[3][0]).toBe('/api/hosted/models/sample/reviews/alternative?branch=west')
  expect(request.mock.calls[3][1]).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: { 'X-Review-User': 'reader' } })
  expect(JSON.parse(request.mock.calls[3][1].body)).toEqual({ ...token, method: 'read' })
  sketchLine()
  const edited = { ...proposal, summary: 'Move it back.' }
  const changed = 'Q'.repeat(43)
  request.mockResolvedValueOnce(result(offer))
    .mockResolvedValueOnce(result({ proposal: edited, confirmation: changed }))
    .mockResolvedValueOnce(result({ alternative: edited }))
  await act(async () => clickButton('Review alternative'))
  expect(JSON.parse(request.mock.calls[4][1].body)).toEqual({ ...token, method: 'preview', proposal })
  expect(screen.getByText('Studio · Entry plan · Revision 8')).toBeVisible()
  expect(screen.getByRole('complementary')).not.toHaveTextContent(confirmation)
  expect(screen.getByRole('img').querySelector('rect')).toBeTruthy()
  expect(screen.getByRole('img').querySelector('line')).toHaveAttribute('x2', '510')
  clickButton('Edit alternative')
  expect(screen.queryByRole('button', { name: 'Submit alternative' })).toBeNull()
  fireEvent.change(screen.getByRole('textbox', { name: 'Alternative summary' }), { target: { value: edited.summary } })
  await act(async () => clickButton('Review alternative'))
  await act(async () => clickButton('Submit alternative'))
  expect(JSON.parse(request.mock.calls[6][1].body)).toEqual({ ...token, method: 'submit', proposal: edited, confirmation: changed })
  expect(screen.getByText('Submitted alternative')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Submit alternative' })).toBeNull()
})

test.each([403, 404])('missing invitation preserves the ordinary shared sheet (%i)', async status => {
  const { request } = await openInvited({ ok: false, status, json: async () => ({ alternative: proposal }) })
  expect(screen.getByText('Entry plan')).toBeVisible()
  expect(screen.queryByText(proposal.summary)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Propose an alternative' })).toBeNull()
  expect(request).toHaveBeenCalledTimes(4)
})

test('reopening a submitted sheet identifies both the recipient and the responding firm', async () => {
  const { request } = await openInvited(result({ alternative: proposal }))
  expect(screen.getByText('Shared with Studio')).toBeVisible()
  expect(screen.getByText(review.summary)).toBeVisible()
  expect(screen.getByText('Submitted for Studio · Entry plan · Revision 8')).toBeVisible()
  expect(screen.getByText(proposal.summary)).toBeVisible()
  const sheet = screen.getByRole('img')
  expect(sheet.querySelector('rect')).toBeTruthy()
  expect(sheet.querySelector('g[stroke-dasharray] line')).toHaveAttribute('x2', '510')
  expect(screen.queryByRole('button', { name: 'Submit alternative' })).toBeNull()
  expect(request).toHaveBeenCalledTimes(4)
})

test.each([401, 403, 404, 409, 'watch'])('a refused recovery clears the sheet but preserves uncertainty (%s)', async status => {
  const { request, stream } = await openInvited()
  sketchLine()
  request.mockResolvedValueOnce(result(offer)).mockRejectedValueOnce(new Error('reply lost'))
  await act(async () => clickButton('Review alternative'))
  await act(async () => clickButton('Submit alternative'))
  if (status === 'watch') {
    let resolve!: (value: unknown) => void
    request.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    clickButton('Check submission')
    await act(async () => stream.close())
    await act(async () => resolve(result({ alternative: proposal })))
  } else {
    request.mockResolvedValueOnce({ ok: false, status, json: async () => ({ alternative: proposal }) })
    await act(async () => clickButton('Check submission'))
  }
  expect(request.mock.calls.slice(3).map(([, init]) => JSON.parse(init.body).method)).toEqual(['read', 'preview', 'submit', 'read'])
  expect(request.mock.calls[1][1].signal.aborted).toBe(true)
  expect(screen.getByRole('alert')).toHaveTextContent('Submission could not be confirmed. Refresh to check your access before trying again.')
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.queryByText(review.summary)).toBeNull()
  expect(screen.queryByText(proposal.summary)).toBeNull()
  expect(screen.queryByText('Reviewing as Studio')).toBeNull()
  expect(screen.queryByText('Submitted alternative')).toBeNull()
  request.mockResolvedValueOnce(reply([]))
  await act(async () => clickButton('Refresh'))
  expect(screen.getByText('No incoming reviews.')).toBeVisible()
  expect(request.mock.calls[7][1].method).toBeUndefined()
})

test('losing the watch during submit withholds even a delayed success', async () => {
  const { request, stream } = await openInvited()
  sketchLine()
  let resolve!: (value: unknown) => void
  request.mockResolvedValueOnce(result(offer)).mockImplementationOnce(() => new Promise(done => { resolve = done }))
  await act(async () => clickButton('Review alternative'))
  clickButton('Submit alternative')
  await act(async () => stream.close())
  expect(request.mock.calls[5][1].signal.aborted).toBe(true)
  await act(async () => resolve(result({ alternative: proposal })))
  expect(screen.getByRole('alert')).toHaveTextContent('Submission could not be confirmed.')
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.queryByText('Submitted alternative')).toBeNull()
  expect(screen.queryByText(proposal.summary)).toBeNull()
  expect(request).toHaveBeenCalledTimes(6)
})

test('a sheet without explicit live capability never requests alternatives', async () => {
  const { request } = await openInvited(undefined, { watch: false, alternatives: true })
  expect(request).toHaveBeenCalledTimes(3)
  expect(screen.queryByRole('button', { name: 'Propose an alternative' })).toBeNull()
})

test('withdrawal aborts a pending preview and a late answer cannot restore confirmation', async () => {
  const { stream, request } = await openInvited()
  sketchLine()
  let resolve!: (value: unknown) => void
  request.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  clickButton('Review alternative')
  await act(async () => stream.close())
  expect(request.mock.calls[4][1].signal.aborted).toBe(true)
  await act(async () => resolve(result(offer)))
  expect(screen.getByRole('alert')).toHaveTextContent('Shared sheet closed')
  expect(screen.queryByText(proposal.summary)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Submit alternative' })).toBeNull()
})

test.each(['different', 'missing', 'same'])('lost submission response checks saved content without a second write (%s)', async state => {
  const { request, stream } = await openInvited()
  sketchLine()
  const saved = state === 'same' ? proposal : state === 'missing' ? null : { ...proposal, summary: 'Keep it here.' }
  request.mockResolvedValueOnce(result(offer))
    .mockRejectedValueOnce(new Error('connection dropped'))
    .mockResolvedValueOnce(result({ alternative: saved }))
  await act(async () => clickButton('Review alternative'))
  await act(async () => clickButton('Submit alternative'))
  expect(screen.queryByText('Submitted alternative')).toBeNull()
  await act(async () => clickButton('Check submission'))
  expect(request.mock.calls.slice(3).map(([, init]) => JSON.parse(init.body).method)).toEqual(['read', 'preview', 'submit', 'read'])
  expect(screen.queryByRole('button', { name: 'Submit alternative' })).toBeNull()
  if (state === 'different') expect(screen.getByRole('alert')).toHaveTextContent('differs from your proposal')
  if (state === 'missing') expect(screen.getByRole('textbox', { name: 'Alternative summary' })).toHaveValue(proposal.summary)
  if (state === 'same') expect(screen.getByText('Submitted alternative')).toBeVisible()
  await act(async () => stream.close())
  expect(screen.getByRole('alert')).toHaveTextContent(state === 'different' ? 'Submission could not be confirmed.' : 'Shared sheet closed.')
})

test.each(['headers', 'body'])('a stalled submission with live access permits only a status read (%s)', async phase => {
  const { request, stream } = await openInvited()
  sketchLine()
  let finish!: (value: unknown) => void
  const stalled = new Promise(resolve => { finish = resolve })
  request.mockResolvedValueOnce(result(offer))
    .mockImplementationOnce(() => phase === 'headers' ? stalled : Promise.resolve({ ok: true, status: 200, json: () => stalled }))
    .mockResolvedValueOnce(result({ alternative: proposal }))
  await act(async () => clickButton('Review alternative'))
  jest.useFakeTimers()
  try {
    await act(async () => clickButton('Submit alternative'))
    await act(async () => stream.enqueue(Uint8Array.of(1)))
    await act(async () => { jest.advanceTimersByTime(15_000) })
    expect(request.mock.calls[5][1].signal.aborted).toBe(true)
    expect(request.mock.calls[1][1].signal.aborted).toBe(false)
    expect(screen.queryByRole('button', { name: 'Submit alternative' })).toBeNull()
    await act(async () => clickButton('Check submission'))
    expect(screen.getByText('Submitted alternative')).toBeVisible()
    await act(async () => finish(phase === 'headers' ? { ok: false, status: 409 } : { alternative: null }))
    expect(screen.getByText('Submitted alternative')).toBeVisible()
    expect(request.mock.calls.slice(3).map(([, init]) => JSON.parse(init.body).method)).toEqual(['read', 'preview', 'submit', 'read'])
  } finally {
    await act(async () => stream.close())
    jest.useRealTimers()
  }
})

/** Open a sheet that includes model changes, which shows the model first, then go to the details to respond. */
function connectedModel() {
  const model: ModelState = { modelId: branchModelId('sample', 'west'), revision: asRevision(7), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  const commit = planCommit(model, [], { idempotencyKey: 'sheet', baseRevision: model.revision,
    actor: { id: 'reader', name: 'Reader', kind: 'human' },
    command: commandSchema.parse({ type: 'create_sheet', sheetId: 'entry', number: 'A-101', name: 'Entry plan' }) }, () => '2026-12-01T00:00:00.000Z')
  if (!commit.ok) throw new Error(commit.error.message)
  return commit.model
}

async function openCompared(model = connectedModel()) {
  const request = jest.fn()
  const onComparison = jest.fn()
  const session = () => onComparison.mock.calls.at(-1)![0] as ReviewComparisonSession | null
  const client = (userId: string) => createElement(Reviews, { model, router: historyRouter, modelId: 'sample', modelName: 'Community Hall', userId, onOpen: () => {}, onComparison })
  const respond = () => act(async () => session()!.details())
  const enter = async (stream: ReadableStreamDefaultController<Uint8Array>) => {
    fireEvent.click(await screen.findByRole('button', { name: /Open review for/ }))
    await act(async () => stream.enqueue(Uint8Array.of(1)))
    expect(screen.queryByRole('complementary')).toBeNull()
    await respond()
  }
  const compare = async () => {
    await act(async () => clickButton('Compare in model'))
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(session()!.review).toMatchObject({ revision: 8, comparison })
  }
  let opened = 0
  /** What the sheet has asked for since it first opened. */
  const sent = () => request.mock.calls.filter(([url]) => String(url).includes('/alternative'))
    .map(([, init]) => (JSON.parse(init.body) as { method: string }).method).slice(opened)
  const stream = queueSheet(request, { comparison })
  globalThis.fetch = request
  historyRouter.replace(main + '?branch=west')
  const { rerender } = render(client('reader'))
  await act(async () => open())
  await enter(stream)
  opened = sent().length
  return { request, stream, session, enter, respond, compare, sent, signIn: (userId: string) => rerender(client(userId)) }
}
const summary = () => screen.getByRole('textbox', { name: 'Alternative summary' })
const sketch = () => screen.getByRole('button', { name: 'Sketch your alternative' })

test('a reference sheet stays behind the marks and is removed on access loss', async () => {
  const { stream } = await openCompared()
  expect(screen.getByText('A-101 · Entry plan · Reference revision 8')).toBeVisible()
  sketchLine()
  expect(sketch().querySelector('image')?.getAttribute('href')).toMatch(/^data:image\/svg\+xml/)
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => stream.close())
  expect(document.querySelector('svg image')).toBeNull()
  expect(screen.queryByText('A-101 · Entry plan · Reference revision 8')).toBeNull()
})

test.each(['copy', 'revision', 'sheet'])('no sketch on the wrong %s', async wrong => {
  const model = connectedModel()
  await openCompared({ ...model, ...(wrong === 'copy' ? { modelId: 'another' }
    : wrong === 'sheet' ? { elements: {} } : { revision: asRevision(9) }) })
  expect(screen.getByText(/reference drawing could not be verified/)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Propose an alternative' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Compare in model' })).toBeVisible()
})

const drawnProposal = { ...proposal, markups: proposal.markups.map(mark => ({ ...mark, y1: 333, y2: 333 })) }
const drawnOffer = { ...offer, proposal: drawnProposal }

test('comparing in the model keeps the summary, marks, chosen shape and a half-placed point', async () => {
  const { request, compare, respond, sent } = await openCompared()
  sketchLine()
  clickButton('Rectangle')
  fireEvent.keyDown(sketch(), { key: 'ArrowDown', shiftKey: true })
  fireEvent.keyDown(sketch(), { key: 'Enter' })
  const before = request.mock.calls.length
  await compare()
  await respond()
  expect(summary()).toHaveValue(proposal.summary)
  expect(sketch().querySelector('line')).toHaveAttribute('x2', '510')
  expect(screen.getByRole('button', { name: 'Rectangle' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText(/Choose the second point/)).toHaveTextContent('Cursor 51% across, 52% down.')
  expect(request).toHaveBeenCalledTimes(before)
  // The kept point is still the first corner of the rectangle.
  fireEvent.keyDown(sketch(), { key: 'ArrowRight', shiftKey: true })
  fireEvent.keyDown(sketch(), { key: 'ArrowDown', shiftKey: true })
  fireEvent.keyDown(sketch(), { key: 'Enter' })
  request.mockResolvedValueOnce(result(drawnOffer))
  await act(async () => clickButton('Review alternative'))
  expect(JSON.parse(request.mock.calls.at(-1)![1].body)).toEqual({ ...token, method: 'preview', proposal: {
    ...drawnProposal, markups: [...drawnProposal.markups, { shape: 'rect', x1: 510, y1: 343, x2: 520, y2: 353 }],
  } })
  expect(sent()).toEqual(['preview'])
})

test('the Reviews button returns to the draft behind a comparison', async () => {
  const { request, compare } = await openCompared()
  sketchLine()
  await compare()
  const before = request.mock.calls.length
  await act(async () => open())
  expect(summary()).toHaveValue(proposal.summary)
  expect(sketch().querySelector('line')).toHaveAttribute('x2', '510')
  expect(request).toHaveBeenCalledTimes(before)
  expect(request.mock.calls[1]![1].signal.aborted).toBe(false)
})

test.each(['before', 'during'])('an alternative reviewed %s a comparison still waits for Submit', async moment => {
  const { request, compare, respond, sent } = await openCompared()
  sketchLine()
  let answer!: (value: unknown) => void
  request.mockImplementationOnce(() => new Promise(done => { answer = done }))
  clickButton('Review alternative')
  if (moment === 'before') await act(async () => answer(result(drawnOffer)))
  await compare()
  if (moment === 'during') await act(async () => answer(result(drawnOffer)))
  await respond()
  expect(screen.getByText('Review your alternative')).toBeVisible()
  expect(screen.getByText(proposal.summary)).toBeVisible()
  expect(sent()).toEqual(['preview'])
  request.mockResolvedValueOnce(result({ alternative: drawnProposal }))
  await act(async () => clickButton('Submit alternative'))
  expect(JSON.parse(request.mock.calls.at(-1)![1].body)).toEqual({ ...token, method: 'submit', proposal: drawnProposal, confirmation })
  expect(screen.getByText('Submitted alternative')).toBeVisible()
  await compare()
  await respond()
  expect(screen.getByText('Submitted alternative')).toBeVisible()
  expect(sent()).toEqual(['preview', 'submit'])
})

test.each(['before', 'during'])('a reply lost %s a comparison still asks to check the submission, never to start again', async moment => {
  const { request, compare, respond, sent } = await openCompared()
  sketchLine()
  let lose!: (error: Error) => void
  request.mockResolvedValueOnce(result(drawnOffer)).mockImplementationOnce(() => new Promise((_, reject) => { lose = reject }))
  await act(async () => clickButton('Review alternative'))
  clickButton('Submit alternative')
  if (moment === 'before') await act(async () => lose(new Error('reply lost')))
  await compare()
  if (moment === 'during') await act(async () => lose(new Error('reply lost')))
  await respond()
  expect(screen.getByRole('alert')).toHaveTextContent('Submission could not be confirmed.')
  expect(screen.queryByRole('button', { name: /Propose an alternative|Submit alternative/ })).toBeNull()
  expect(sent()).toEqual(['preview', 'submit'])
  request.mockResolvedValueOnce(noneSaved)
  await act(async () => clickButton('Check submission'))
  expect(summary()).toHaveValue(proposal.summary)
})

test('a sheet with no draft checks again for a saved alternative after a comparison', async () => {
  const { request, compare, respond, sent } = await openCompared()
  expect(screen.getByRole('button', { name: 'Propose an alternative' })).toBeVisible()
  await compare()
  request.mockResolvedValueOnce(result({ alternative: drawnProposal }))
  await respond()
  expect(sent()).toEqual(['read'])
  expect(screen.getByText('Submitted alternative')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Propose an alternative' })).toBeNull()
})

test('a saved alternative that arrives after the sheet is opened again stays out of the new one', async () => {
  let answer!: (saved: unknown) => void
  const { request } = await openInvited(new Promise(resolve => { answer = resolve }))
  const stream = queueSheet(request)
  await act(async () => clickButton('Back to reviews'))
  fireEvent.click(await screen.findByRole('button', { name: /Open review for/ }))
  await act(async () => stream.enqueue(Uint8Array.of(1)))
  expect(await screen.findByRole('button', { name: 'Propose an alternative' })).toBeVisible()
  await act(async () => answer(result({ alternative: proposal })))
  expect(screen.queryByText('Submitted alternative')).toBeNull()
  expect(screen.getByRole('button', { name: 'Propose an alternative' })).toBeVisible()
})

test.each([
  'the comparison closes',
  'the live access ends',
  'the page is left',
  'the person goes back to the list',
  'another person signs in',
])('a draft is gone once %s', async (how) => {
  const { request, stream, session, enter, compare, sent, signIn } = await openCompared()
  sketchLine()
  clickButton('Rectangle')
  fireEvent.keyDown(sketch(), { key: 'Enter' })
  const next = queueSheet(request, { comparison })
  if (how === 'the person goes back to the list') await act(async () => clickButton('Back to reviews'))
  else {
    await compare()
    if (how === 'the live access ends') await act(async () => stream.close())
    else if (how === 'the page is left') fireEvent(window, new Event('pagehide'))
    else if (how === 'another person signs in') signIn('colleague')
    else act(() => session()!.close())
    expect(session()).toBeNull()
    await act(async () => open())
  }
  expect(request.mock.calls[1]![1].signal.aborted).toBe(true)
  await enter(next)
  expect(screen.queryByText(proposal.summary)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Sketch your alternative' })).toBeNull()
  clickButton('Propose an alternative')
  expect(summary()).toHaveValue('')
  expect(sketch().querySelector('line')).toBeNull()
  expect(screen.getByText(/Choose the first point/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Line' })).toHaveAttribute('aria-pressed', 'true')
  expect(new Set(sent())).toEqual(new Set(['read']))
})

const recorded = {
  key: 'C'.repeat(43), project: 'Community Hall', title: review.title, revision: review.revision, summary: review.summary,
}
const preview = {
  choice: recorded, confirmation,
  detail: {
    detailKey: recorded.key, revision: recorded.revision, sheet: { name: 'Entry plan', width: 1000, height: 600 },
    markups: [{ shape: 'rect', x1: 25, y1: 45, x2: 50, y2: 55 }],
  },
  audience: [{ name: 'Example Survey', invited: false }, { name: 'Example Lighting', invited: true }],
}
function openPublisher(records = [recorded]) {
  // A publisher does not have to be a recipient of an earlier review.
  const request = jest.fn()
    .mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ context: { ...activeList.context, choices: [{ name: 'Studio & Partners', key: 'one' }, { name: 'Workshop', key: 'two' }] }, publication: true }) })
    .mockResolvedValueOnce(result({ choices: records }))
  globalThis.fetch = request
  historyRouter.replace(main + '?branch=west')
  render(reviews())
  open()
  return request
}

test('the acting firm previews exactly the selected marks, summary and audience before an explicit publication', async () => {
  const request = openPublisher()
    .mockResolvedValueOnce(result(preview))
    .mockResolvedValueOnce(result({ published: true }))
  fireEvent.click(await screen.findByRole('button', { name: 'Preview publication' }))
  const image = await screen.findByRole('img')
  expect(image.querySelectorAll('rect')).toHaveLength(1)
  expect(image.querySelector('rect')).toHaveAttribute('x', '25')
  expect(image.querySelector('rect')).toHaveAttribute('height', '10')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('Reviewing as Studio & Partners')).toBeVisible()
  expect(screen.getByText(recorded.project)).toBeVisible()
  expect(screen.getByText(recorded.title)).toBeVisible()
  expect(screen.getByText(recorded.summary)).toBeVisible()
  expect(screen.getByText('Example Survey').closest('li')).toHaveTextContent('View only')
  expect(screen.getByText('Example Lighting').closest('li')).toHaveTextContent('Can submit an alternative')
  expect(screen.getByRole('complementary')).not.toHaveTextContent(confirmation)
  expect(screen.getByRole('complementary')).not.toHaveTextContent(recorded.key)
  expect(request).toHaveBeenCalledTimes(3)
  clickButton('Publish review')
  expect(screen.queryByText(recorded.summary)).toBeNull()
  expect(await screen.findByText('Review published.')).toBeVisible()
  expect(request).toHaveBeenCalledTimes(4)
  const target = { version: 'active', key: recorded.key, revision: recorded.revision }
  expect(request.mock.calls.slice(1).map(([url, init]) => {
    expect(url).toBe('/api/hosted/models/sample/reviews/publication?branch=west')
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'X-Review-User': 'reader', 'X-Review-Firm': 'Studio%20%26%20Partners' } })
    return JSON.parse(init.body)
  })).toEqual([{ method: 'list', version: 'active' }, { method: 'preview', ...target }, { method: 'publish', ...target, confirmation }])
})

async function lostPublication() {
  const request = openPublisher().mockResolvedValueOnce(result(preview)).mockRejectedValueOnce(new Error('reply lost'))
  fireEvent.click(await screen.findByRole('button', { name: 'Preview publication' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Publish review' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Retry will publish this same review to the same firms')
  expect(screen.queryByText('Example Survey')).toBeNull()
  expect(screen.queryByText(recorded.summary)).toBeNull()
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.getByRole('complementary')).not.toHaveTextContent(recorded.key)
  expect(screen.getByRole('complementary')).not.toHaveTextContent(confirmation)
  return request
}

test('a lost publication reply can only retry the exact request by explicit action', async () => {
  jest.useFakeTimers()
  try {
    const request = await lostPublication()
    await act(async () => { jest.advanceTimersByTime(60_000) })
    expect(request).toHaveBeenCalledTimes(4)
    let resolve!: (value: unknown) => void
    request.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    const retry = screen.getByRole('button', { name: 'Retry publication' })
    act(() => { fireEvent.click(retry); fireEvent.click(retry) })
    expect(request).toHaveBeenCalledTimes(5)
    const [url, first] = request.mock.calls[3]
    expect(request.mock.calls[4][0]).toBe(url)
    expect(request.mock.calls[4][1]).toMatchObject({ body: first.body, headers: first.headers })
    expect(JSON.parse(first.body)).toEqual({
      method: 'publish', version: 'active', key: recorded.key, revision: recorded.revision, confirmation,
    })
    await act(async () => resolve(result({ published: true })))
    expect(screen.getByText('Review published.')).toBeVisible()
    expect(screen.queryByText('Retry publication')).toBeNull()
  } finally {
    jest.useRealTimers()
  }
})

test.each([401, 403, 404, 409])('refusal of a publication retry retires the confirmation (%i)', async status => {
  const request = await lostPublication()
  request.mockResolvedValueOnce({ ok: false, status })
  await act(async () => clickButton('Retry publication'))
  expect(screen.getByRole('alert')).toHaveTextContent('Publication still unconfirmed.')
  expect(screen.getByRole('alert')).toHaveTextContent(status === 409 ? 'Refresh and preview' : 'Refresh to check your access')
  expect(screen.queryByText('Retry publication')).toBeNull()
  expect(screen.queryByText('Review published.')).toBeNull()
  expect(screen.queryByText(recorded.summary)).toBeNull()
  expect(request).toHaveBeenCalledTimes(5)
})

test('an old timed-out publication cannot replace a later refusal', async () => {
  jest.useFakeTimers()
  try {
    let finish!: (value: unknown) => void
    const request = openPublisher().mockResolvedValueOnce(result(preview))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce({ ok: false, status: 409 })
    fireEvent.click(await screen.findByRole('button', { name: 'Preview publication' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Publish review' }))
    await act(async () => { jest.advanceTimersByTime(15_000) })
    expect(request.mock.calls[3][1].signal.aborted).toBe(true)
    await act(async () => clickButton('Retry publication'))
    await act(async () => finish(result({ published: true })))
    expect(screen.getByRole('alert')).toHaveTextContent('Publication still unconfirmed.')
    expect(screen.queryByText('Review published.')).toBeNull()
    expect(request).toHaveBeenCalledTimes(5)
  } finally {
    jest.useRealTimers()
  }
})

test('switching firms during retry cancels the pending request and discards its late reply', async () => {
  const request = await lostPublication()
  let finish!: (value: unknown) => void
  request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce(result({ reviews: [], context: { ...activeList.context, selected: 'two' } }))
  clickButton('Retry publication')
  clickButton('Switch to Workshop')
  expect(request.mock.calls[4][1].signal.aborted).toBe(true)
  expect(await screen.findByText('Reviewing as Workshop')).toBeVisible()
  await act(async () => finish(result({ published: true })))
  expect(screen.queryByText('Review published.')).toBeNull()
  expect(screen.queryByText('Retry publication')).toBeNull()
  expect(screen.queryByText(recorded.summary)).toBeNull()
})

test('stale publication removes the consent prompt and requires a new preview', async () => {
  const request = openPublisher()
    .mockResolvedValueOnce(result(preview))
    .mockResolvedValueOnce({ ok: false, status: 409 })
  fireEvent.click(await screen.findByRole('button', { name: 'Preview publication' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Publish review' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Refresh and preview it again')
  expect(screen.queryByText('Example Survey')).toBeNull()
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.queryByText('Publish review')).toBeNull()
  expect(request).toHaveBeenCalledTimes(4)
})

test('changing firms aborts the preview and a late response cannot authorize publication', async () => {
  let finish!: (value: unknown) => void
  const request = openPublisher()
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce(result({ reviews: [], context: { ...activeList.context, selected: 'two' } }))
  fireEvent.click(await screen.findByRole('button', { name: 'Preview publication' }))
  clickButton('Switch to Workshop')
  expect(request.mock.calls[2][1].signal.aborted).toBe(true)
  expect(await screen.findByText('Reviewing as Workshop')).toBeVisible()
  await act(async () => { finish(result(preview)) })
  expect(screen.queryByText(recorded.summary)).toBeNull()
  expect(screen.queryByText('Publish review')).toBeNull()
})

test('indistinguishable choices cannot be previewed or published', async () => {
  openPublisher([recorded, { ...recorded, key: 'D'.repeat(43) }])
  expect(await screen.findByRole('alert')).toHaveTextContent('Publication closed')
  expect(screen.queryByText('Preview publication')).toBeNull()
})

test('changed text invalidates even a matching preview key and revision', async () => {
  openPublisher().mockResolvedValueOnce(result({ ...preview, choice: { ...recorded, summary: 'New summary' } }))
  fireEvent.click(await screen.findByRole('button', { name: 'Preview publication' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Refresh and preview it again')
  expect(screen.queryByText('New summary')).toBeNull()
  expect(screen.queryByText('Publish review')).toBeNull()
})

test('idle withdrawal removes the private preview and stops further checks', async () => {
  jest.useFakeTimers()
  try {
    const request = openPublisher()
      .mockResolvedValueOnce(result(preview))
      .mockResolvedValueOnce({ ok: false, status: 403 })
    fireEvent.click(await screen.findByRole('button', { name: 'Preview publication' }))
    expect(await screen.findByRole('button', { name: 'Publish review' })).toBeVisible()
    await act(async () => { jest.advanceTimersByTime(15_000) })
    expect(screen.getByRole('alert')).toHaveTextContent('Publication closed')
    expect(screen.queryByText(recorded.summary)).toBeNull()
    expect(screen.queryByText('Example Lighting')).toBeNull()
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.queryByText('Publish review')).toBeNull()
    await act(async () => { jest.advanceTimersByTime(30_000) })
    expect(request).toHaveBeenCalledTimes(4)
  } finally {
    jest.useRealTimers()
  }
})

test('published model comparison retains its live watch outside the panel and clears on withdrawal', async () => {
  const context = { selected: 'here', choices: [{ key: 'here', name: 'Studio' }], version: 'current' }
  const card = { ...review, detailKey: 'selected' }
  const detail = { detailKey: card.detailKey, revision: card.revision, sheet: { name: 'Plan', width: 100, height: 100 },
    markups: [{ shape: 'line', x1: 1, y1: 1, x2: 2, y2: 2 }], comparison }
  const live = listStream(), onComparison = jest.fn()
  globalThis.fetch = jest.fn()
    .mockResolvedValueOnce(result({ context, reviews: [card], watch: true }))
    .mockResolvedValueOnce(live.response)
    .mockResolvedValueOnce(result({ context, reviews: [card], detail }))
  historyRouter.replace(main + '?branch=west')
  render(createElement(Reviews, { router: historyRouter, modelId: 'sample', modelName: 'Community Hall', userId: 'reader', onOpen: () => {}, onComparison }))
  open()
  fireEvent.click(await screen.findByRole('button', { name: /Open review for/ }))
  await act(async () => live.stream.enqueue(Uint8Array.of(1)))
  expect(screen.queryByRole('complementary', { name: 'Shared reviews' })).toBeNull()
  expect(onComparison).toHaveBeenLastCalledWith({ review: { modelId: 'sample', branchId: 'west', revision: 8, comparison }, close: expect.any(Function), details: expect.any(Function) })
  expect(live.cancel).not.toHaveBeenCalled()
  await act(async () => live.stream.close())
  expect(onComparison).toHaveBeenLastCalledWith(null)
})

test.each([false, true])('publication requires native comparison review and keeps its current preview checks alive (%s)', async changed => {
  jest.useFakeTimers()
  try {
    const comparison = { title: 'Additional equipment', summary: 'Review the proposed location.', changes: [{ id: 'unit-b',
      label: 'Unit B', rationale: 'Review service access.', after: { kind: 'part', typeId: 'catalog:type', levelId: 'L1',
        position: { x: 1, y: 2 }, offsetMm: 0, rotationDeg: 0, mark: 'B', values: {} } }] }
    const shown = { ...preview, detail: { ...preview.detail, comparison,
      sheet: { ...preview.detail.sheet, height: 666, ...(!changed && { referenceSheetId: 'entry' }) } } }
    const onComparison = jest.fn()
    const request = jest.fn()
      .mockResolvedValueOnce(result({ context: activeList.context, publication: true, reviews: [] }))
      .mockResolvedValueOnce(result({ choices: [recorded] }))
      .mockResolvedValueOnce(result(shown))
      .mockResolvedValueOnce(result(changed ? { ...shown, confirmation: 'Z'.repeat(43) } : { published: true }))
    globalThis.fetch = request
    historyRouter.replace(main + '?branch=west')
    render(createElement(Reviews, { router: historyRouter, model: connectedModel(), modelId: 'sample', modelName: 'Community Hall', userId: 'reader', onOpen: () => {}, onComparison }))
    await act(async () => open())
    await act(async () => clickButton('Preview publication'))
    if (changed) {
      expect(screen.getByText(/reference drawing could not be verified/)).toBeVisible()
      expect(screen.queryByText(/Only selected marks/)).toBeNull()
    } else {
      expect(screen.getByText('A-101 · Entry plan · Reference revision 8')).toBeVisible()
      expect(document.querySelector('svg image')?.getAttribute('href')).toMatch(/^data:image\/svg\+xml/)
    }
    expect(screen.getByRole('button', { name: 'Publish review' })).toBeDisabled()
    await act(async () => clickButton('Review selected changes in model'))
    expect(screen.getByRole('button', { name: 'Reviews' })).toBeDisabled()
    expect(screen.queryByRole('complementary')).toBeNull()
    const session = onComparison.mock.calls.at(-1)![0]
    expect(JSON.parse(request.mock.calls[2]![1].body)).toMatchObject({ method: 'preview', previewComparison: true })
    expect(session.review.comparison).toEqual(comparison)
    expect(session.detailsLabel).toBe('Return to publication')
    expect(request).toHaveBeenCalledTimes(3)
    if (changed) {
      await act(async () => jest.advanceTimersByTimeAsync(15_001))
      expect(onComparison).toHaveBeenLastCalledWith(null)
      expect(screen.getByRole('alert')).toHaveTextContent('changed')
      expect(screen.queryByRole('button', { name: 'Publish review' })).toBeNull()
    } else {
      await act(async () => session.details())
      expect(screen.getByText('A-101 · Entry plan · Reference revision 8')).toBeVisible()
      expect(screen.getByRole('button', { name: 'Publish review' })).toBeEnabled()
      expect(request).toHaveBeenCalledTimes(3) // returning never confirms
      await act(async () => clickButton('Publish review'))
      expect(screen.getByText('Review published.')).toBeVisible()
      expect(JSON.parse(request.mock.calls.at(-1)![1].body)).toMatchObject({ method: 'publish', confirmation, includeComparison: true })
    }
  } finally { jest.useRealTimers() }
})
