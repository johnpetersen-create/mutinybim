import { act, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { matchesGuide } from '../src/editor/proposals/review-guide-context'
import { ReviewGuideTab, type ReviewGuide } from '../src/editor/proposals/ReviewGuide'

const guide: ReviewGuide = {
  id: 'review', modelId: 'model', branchId: 'east', revision: 7, userId: 'reviewer',
  name: 'Site', base: 'Previous', proposed: 'Current', badge: 'Scope', summaryLabel: 'View scope', summary: () => null,
  stops: [{ name: 'Entry', title: 'Ramp', description: 'New landing', consequence: 'More room to turn',
    question: 'Check the grade', drawings: [{ name: 'Site plan', alt: 'Entry', image: '', paper: { x: 100, y: 100 } }] }],
}
const current = { modelId: 'model~east', revision: 7 }

test('a guide requires the matching live person, copy and revision', () => {
  const match = (user: string | undefined, copy: string | null, snapshot: typeof current | null, live = true) =>
    matchesGuide(guide, user, copy, snapshot, live)
  expect(match('reviewer', 'east', current)).toBe(true)
  expect(match('reviewer', 'east', current, false)).toBe(false)
  expect(match(undefined, 'east', current)).toBe(false)
  expect(match('other', 'east', current)).toBe(false)
  expect(match('reviewer', null, current)).toBe(false)
  expect(match('reviewer', 'east', null)).toBe(false)
  expect(match('reviewer', 'east', { ...current, revision: 8 })).toBe(false)
  for (const modelId of ['model', 'other~east', 'model~west']) {
    expect(match('reviewer', 'east', { ...current, modelId })).toBe(false)
  }
})

test('Main and branch guides do not substitute for each other or an empty review', () => {
  const main = { ...guide, branchId: null }
  expect(matchesGuide(main, 'reviewer', null, { ...current, modelId: 'model' }, true)).toBe(true)
  expect(matchesGuide(main, 'reviewer', null, current, true)).toBe(false)
  expect(matchesGuide({ ...guide, stops: [] }, 'reviewer', 'east', current, true)).toBe(false)
  expect(matchesGuide({ ...guide, stops: [{ ...guide.stops[0]!, drawings: [] }] }, 'reviewer', 'east', current, true)).toBe(false)
})

test('the guide summary can open a specific drawing and resumes at the selected change', () => {
  HTMLElement.prototype.scrollTo ??= jest.fn()
  HTMLElement.prototype.scrollIntoView ??= jest.fn()
  const entry = guide.stops[0]!
  const drawing = (name: string) => ({
    ...entry.drawings[0]!, name, alt: name, image: name + '.svg', target: { kind: 'sheet' as const, id: name },
  })
  const review: ReviewGuide = {
    ...guide,
    stops: [{ ...entry, drawings: [drawing('A-100')] },
      { ...entry, name: 'Landing', drawings: [drawing('A-101'), drawing('A-301'), drawing('A-501')] }],
    summary: (goTo, active) => createElement('div', null,
      createElement('p', null, 'Selected: ' + active),
      createElement('button', { onClick: () => goTo(1, 1) }, 'See section'),
      createElement('button', { onClick: () => goTo(1) }, 'See plan'),
      createElement('button', { onClick: () => goTo(1, 5) }, 'Past last drawing')),
  }
  const onLocate = jest.fn()
  render(createElement(ReviewGuideTab, { guide: review, initiallyOpen: true, onLocate }))
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  click('Scope')
  expect(screen.getByText('Selected: 0')).toBeTruthy()
  click('See section')
  expect(screen.getByRole('img').getAttribute('alt')).toBe('A-301')
  click('Scope')
  expect(screen.getByText('Selected: 1')).toBeTruthy()
  // A user can scroll the strip away, then reopen the same drawing.
  const section = screen.getByRole('button', { name: 'A-301' })
  section.scrollIntoView = jest.fn()
  click('See section')
  expect(section.scrollIntoView).toHaveBeenCalled()
  click('Scope')
  click('See plan')
  expect(screen.getByRole('img').getAttribute('alt')).toBe('A-101')
  click('Scope')
  click('Past last drawing')
  expect(screen.getByRole('button', { name: 'A-501' }).getAttribute('aria-pressed')).toBe('true')
  click('Scope')
  click('See section')
  click('Open in model')
  expect(onLocate).toHaveBeenCalledWith({ kind: 'sheet', id: 'A-301' })
})

test('tabs and summary jumps keep the notes with their drawing', () => {
  HTMLElement.prototype.scrollTo ??= jest.fn()
  HTMLElement.prototype.scrollIntoView ??= jest.fn()
  const entry = guide.stops[0]!
  const drawing = (name: string, note?: string) => ({
    ...entry.drawings[0]!, name, alt: name, image: name + '.svg',
    scope: note && createElement('details', null, createElement('summary', null, note)),
  })
  const review: ReviewGuide = {
    ...guide,
    stops: [{ ...entry, scope: 'Check the landing', drawings: [
      drawing('Plan', 'Check the turning radius'), drawing('Section', 'Check the slope'), drawing('Detail'),
    ] }],
    summary: goTo => createElement('button', { onClick: () => goTo(0, 1) }, 'See section'),
  }
  const { container } = render(createElement(ReviewGuideTab, { guide: review, initiallyOpen: true }))
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const panel = container.querySelector<HTMLElement>('.rg-scroll')!
  panel.scrollTo = jest.fn()
  expect(screen.queryByText('Check the landing')).toBeNull()
  // Partial notes keep these drawings as alternate views of a single change.
  expect(screen.queryByRole('button', { name: /Next ·/ })).toBeNull()
  fireEvent.click(screen.getByText('Check the turning radius'))
  expect(container.querySelector('details')?.open).toBe(true)
  click('Section')
  expect(panel.scrollTo).toHaveBeenCalledWith(0, 0)
  expect(screen.queryByText('Check the turning radius')).toBeNull()
  expect(screen.getByText('Check the slope').closest('details')?.open).toBe(false)
  click('Detail')
  expect(screen.queryByText('Check the slope')).toBeNull()
  expect(screen.getByText('Check the landing')).toBeTruthy()
  click('Scope')
  click('See section')
  expect(screen.getByRole('img').getAttribute('alt')).toBe('Section')
  expect(screen.getByText('Check the slope')).toBeTruthy()
  expect(screen.queryByText('Check the landing')).toBeNull()
})

test('a summary jump keeps the last visible stop visited and skips an immediate redirect', async () => {
  HTMLElement.prototype.scrollTo ??= jest.fn()
  HTMLElement.prototype.scrollIntoView ??= jest.fn()
  const entry = guide.stops[0]!
  const review: ReviewGuide = {
    ...guide, stops: ['Entry', 'Landing', 'Exit'].map(name => ({
      ...entry, name, drawings: [{ ...entry.drawings[0]!, image: name + '.svg', alt: name }],
    })),
    summary: goTo => createElement('button', { onClick: () => goTo(1) }, 'See landing'),
  }
  const { container } = render(createElement(ReviewGuideTab, { guide: review, initiallyOpen: true }))
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const visited = () => screen.queryAllByLabelText('Visited').map(icon => icon.closest('button')?.textContent)
  // The host can restore a specific drawing via the summary before first paint.
  click('Scope')
  click('See landing')
  expect(visited()).toEqual([])
  fireEvent.click(container.querySelector('.rg-next')!)
  expect(screen.getByRole('img').getAttribute('alt')).toBe('Exit')
  await act(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
  fireEvent.click(container.querySelector('.rg-next')!)
  expect(visited()).toContain('Exit')
  click('See landing')
  expect(visited()).toEqual(['Exit'])
})

test('Next and Previous follow individually scoped drawings across stops and return from the summary', () => {
  HTMLElement.prototype.scrollTo ??= jest.fn()
  HTMLElement.prototype.scrollIntoView ??= jest.fn()
  const entry = guide.stops[0]!
  const stop = (name: string, count: number) => ({
    ...entry, name, drawings: Array.from({ length: count }, (_, i) => {
      const sheet = name + (i + 1)
      return { ...entry.drawings[0]!, name: sheet, alt: sheet, image: sheet + '.svg', scope: 'Notes for ' + sheet }
    }),
  })
  const review: ReviewGuide = {
    ...guide, stops: [stop('A', 2), stop('B', 7)],
    summary: () => 'All drawings',
  }
  const { container } = render(createElement(ReviewGuideTab, { guide: review, initiallyOpen: true }))
  const next = () => container.querySelector<HTMLButtonElement>('.rg-next')!
  const check = (sheet: string) => {
    expect(screen.getByRole('img').getAttribute('alt')).toBe(sheet)
    expect(screen.getByText('Notes for ' + sheet)).toBeTruthy()
  }
  const sheets = ['A1', 'A2', 'B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7']
  check('A1')
  for (const sheet of sheets.slice(1)) {
    expect(next().textContent).toBe('Next · ' + sheet)
    fireEvent.click(next())
    check(sheet)
  }
  expect(next().textContent).toBe('View scope')
  fireEvent.click(next())
  expect(screen.getByText('All drawings')).toBeTruthy()
  fireEvent.click(next())
  check('B7')
  for (const sheet of sheets.slice(0, -1).reverse()) {
    const back = screen.getByRole('button', { name: 'Previous · ' + sheet })
    back.focus()
    fireEvent.click(back)
    check(sheet)
  }
  expect(screen.getByRole('region', { name: guide.name }).contains(document.activeElement)).toBe(true)
  expect(screen.queryByRole('button', { name: /Previous ·/ })).toBeNull()
})

test('a long set opens one sheet at a time and only offers live model targets', () => {
  HTMLElement.prototype.scrollTo ??= jest.fn()
  HTMLElement.prototype.scrollIntoView ??= jest.fn()
  const entry = guide.stops[0]!
  const drawings = Array.from({ length: 43 }, (_, i) => {
    const name = 'Sheet ' + (i + 1)
    return { ...entry.drawings[0]!, name, alt: name, image: name + '.svg', target: { kind: 'sheet' as const, id: name } }
  })
  const onLocate = jest.fn()
  render(createElement(ReviewGuideTab, {
    guide: { ...guide, stops: [{ ...entry, drawings }] }, initiallyOpen: true, onLocate,
    canLocate: target => target.id !== 'Sheet 43',
  }))
  const picker = screen.getByRole('combobox', { name: 'Drawing' })
  const button = (name: string) => screen.getByRole('button', { name })
  fireEvent.change(picker, { target: { value: '1' } })
  fireEvent.click(button('Previous drawing'))
  expect(document.activeElement).toBe(picker)
  fireEvent.change(picker, { target: { value: '41' } })
  button('Next drawing').focus()
  fireEvent.click(button('Next drawing'))
  expect(document.activeElement).toBe(picker)
  expect(screen.getByRole('img').getAttribute('alt')).toBe('Sheet 43')
  expect(screen.queryByRole('button', { name: 'Open in model' })).toBeNull()
  expect(button('Next drawing').hasAttribute('disabled')).toBe(true)
  fireEvent.click(button('Previous drawing'))
  expect(screen.getByRole('img').getAttribute('alt')).toBe('Sheet 42')
  fireEvent.click(button('Close review'))
  const reopen = button('Site · Scope')
  expect(document.activeElement).toBe(reopen)
  fireEvent.click(reopen)
  fireEvent.click(button('Open in model'))
  expect(onLocate).toHaveBeenCalledWith({ kind: 'sheet', id: 'Sheet 42' })
})

test.each(['stop', 'drawing'])('a guide refresh can withdraw the selected %s and retain the remaining drawings', (removed) => {
  HTMLElement.prototype.scrollTo ??= jest.fn()
  HTMLElement.prototype.scrollIntoView ??= jest.fn()
  const entry = guide.stops[0]!
  const first = { ...entry.drawings[0]!, image: 'plan.svg' }
  const next = { ...first, name: 'Section', alt: 'Section', image: 'section.svg' }
  const show = (stops: ReviewGuide['stops']) =>
    createElement(ReviewGuideTab, { guide: { ...guide, stops }, initiallyOpen: true })
  const landing = { ...entry, name: 'Landing', drawings: [first, next] }
  const start = { ...entry, drawings: [first] }
  const { rerender } = render(show([start, landing]))
  fireEvent.click(screen.getByRole('button', { name: /^2 Landing$/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Section' }))
  expect(screen.getByRole('img').getAttribute('alt')).toBe('Section')
  rerender(show(removed === 'stop' ? [start] : [start, { ...landing, drawings: [first] }]))
  expect(screen.getByRole('button', { name: 'Site plan' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByText(removed === 'stop' ? 'Change 1 of 1' : 'Change 2 of 2')).toBeTruthy()
  expect(screen.getByRole('img').getAttribute('alt')).toBe('Entry')
})

test('replacing a comparison with an after-only drawing shows the new image', () => {
  HTMLElement.prototype.scrollTo ??= jest.fn()
  HTMLElement.prototype.scrollIntoView ??= jest.fn()
  const entry = guide.stops[0]!
  const drawing = { ...entry.drawings[0]!, image: 'now.svg' }
  const show = (withBefore: boolean) => createElement(ReviewGuideTab, {
    guide: { ...guide, stops: [{ ...entry, drawings: [withBefore ? { ...drawing, before: 'old.svg' } : drawing] }] },
    initiallyOpen: true,
  })
  const { rerender } = render(show(true))
  fireEvent.click(screen.getByRole('button', { name: 'Before' }))
  expect(screen.getByRole('img').getAttribute('src')).toBe('old.svg')
  rerender(show(false))
  expect(screen.getByRole('img').getAttribute('src')).toBe('now.svg')
  expect(screen.queryByRole('button', { name: 'Before' })).toBeNull()
})

test('replacing a focused drawing picker with short tabs keeps shortcuts in the guide', () => {
  HTMLElement.prototype.scrollTo ??= jest.fn()
  HTMLElement.prototype.scrollIntoView ??= jest.fn()
  const entry = guide.stops[0]!
  const show = (count: number) => createElement(ReviewGuideTab, {
    guide: { ...guide, stops: [{ ...entry, drawings: Array.from({ length: count }, (_, i) => ({
      ...entry.drawings[0]!, name: 'Plan ' + i, image: 'plan-' + i + '.svg',
    })) }] },
    initiallyOpen: true,
  })
  const { rerender } = render(show(7))
  screen.getByRole('combobox', { name: 'Drawing' }).focus()
  rerender(show(6))
  expect(screen.getByRole('region', { name: guide.name }).contains(document.activeElement)).toBe(true)
  expect(screen.getByRole('button', { name: 'Plan 0' }).getAttribute('aria-pressed')).toBe('true')
})
