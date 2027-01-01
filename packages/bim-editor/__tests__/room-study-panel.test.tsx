// SPDX-License-Identifier: Apache-2.0
/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { asElementId, asRevision, DEFAULT_SETTINGS, type ModelState, type Space } from '@permitzip/bim-kernel'
import { RoomFieldPanel } from '../src/editor/ventilation/RoomFieldPanel'

const intent = { modelId: 'office', revision: 4, spaceId: 's1' }
const room: Space = {
  id: asElementId('s1'), kind: 'space', number: '1', name: 'Study', version: 1, authoredRev: {},
  partition: { level: 'Level 1', zone: 'Z', discipline: 'architecture' },
  levelId: asElementId('level'), ceilingHeightMm: 2500, bounds: { kind: 'none' }, origin: { kind: 'drawn' },
}
const model: ModelState = {
  modelId: intent.modelId, revision: asRevision(4), elements: { s1: room }, connections: [], settings: DEFAULT_SETTINGS,
}
const job = { jobId: 'j1', fingerprint: 'input-v1', revision: 4 }
const summary = {
  ...job, modelId: 'office', cells: 400, weather: 'Design day',
  spec: { spaceId: 's1', caseId: 'winter', start: 0, intervals: 2, substeps: 600, withModelHVAC: true },
  protocol: { engines: ['EnergyPlus','OpenFOAM'], budget: '30 min', scope: 'Research only.' },
  playback: { frames: 4, release: 'Includes terminal conditions.' },
  timeControl: {
    policy: 'Keep playback times.', maxCo: 0.5, nominalBoundaryCo: 3.31, nominalAboveLimit: true,
    baseLimit: 1000, refinedLimit: 2000,
  },
  hvacReview: {
    sources: [{ id: 'S', handlerId: 'ahu1' }, { id: 'R' }],
    scope: 'Prescribed terminals', outdoorSource: 'No intake', warnings: ['Verify the design day.'],
  },
  terminals: [{ id: 'S', kind: 'supply', temperatureK: 287.15, flowM3s: 0.05 }, { id: 'R', kind: 'return', flowM3s: 0.05 }],
  derivedInputs: { Zone: { Study: {} } },
}
const review = { ...job, status: 'review', summary }
const answer = (body: unknown) => ({ ok: true, status: 200, json: async () => body })
const previous = globalThis.fetch
const http = jest.fn()
beforeEach(() => {
  globalThis.fetch = http
  window.history.replaceState(null, '', '#room-study=' + encodeURIComponent(JSON.stringify(intent)))
})
afterEach(() => {
  globalThis.fetch = previous
  http.mockReset()
  window.history.replaceState(null, '', window.location.pathname)
})
function panel(m = model) {
  return <RoomFieldPanel model={m} fieldModelId={m.modelId}>{null}</RoomFieldPanel>
}
function click(name: string) { fireEvent.click(screen.getByRole('button', { name })) }
function enterKey(value: string) {
  fireEvent.change(screen.getByLabelText('Operator key'), { target: { value } })
}

it('opens an agent request without preparing, running or publishing until each separate decision', async () => {
  const message = 'Peak Courant 0.382 (limit 0.5). Numerical checks only.'
  http.mockResolvedValueOnce(answer(review)).mockResolvedValueOnce(answer({ ...job, status: 'running' }))
    .mockResolvedValueOnce(answer({ ...job, summary, status: 'qualified', message }))
    .mockResolvedValueOnce(answer({ ...job, status: 'published' })).mockResolvedValueOnce({ status: 204 })
  render(panel())
  expect(http).not.toHaveBeenCalled()
  click('Prepare study')
  await screen.findByText('Verify the design day.')
  expect(screen.queryByText(message)).toBeNull()
  expect(http).toHaveBeenNthCalledWith(1, '/api/thermal/room-study?model=office',
    expect.objectContaining({ body: JSON.stringify({ action: 'prepare', plan: intent }) }))
  expect(screen.getByText(/Design flow exceeds the step budget/)).toBeInTheDocument()
  expect(screen.getByText(/14.00 °C/)).toBeInTheDocument()
  click('Approve and run')
  await screen.findByText('Enter your operator key to continue.')
  expect(http).toHaveBeenCalledTimes(1)
  enterKey('review-only')
  click('Approve and run')
  await screen.findByText(/Solvers running/)
  expect(http).toHaveBeenNthCalledWith(2, '/api/thermal/room-study?model=office', expect.objectContaining({
    body: JSON.stringify({ action: 'approve', jobId: 'j1', fingerprint: job.fingerprint }),
    headers: expect.objectContaining({ 'X-Mutiny-Room-Operator': 'review-only' }),
  }))
  click('Check status')
  await screen.findByText('Publish to this copy')
  expect(screen.getByText(message)).toBeVisible()
  expect(screen.getByLabelText('Operator key')).toHaveValue('')
  expect(http).toHaveBeenCalledTimes(3)
  enterKey('release-only')
  click('Publish to this copy')
  await screen.findByText(/Published to this copy/)
  expect(screen.queryByText(message)).toBeNull()
  expect(http).toHaveBeenNthCalledWith(4, '/api/thermal/room-study?model=office', expect.objectContaining({
    body: JSON.stringify({ action: 'publish', jobId: 'j1', fingerprint: job.fingerprint }),
    headers: expect.objectContaining({ 'X-Mutiny-Room-Operator': 'release-only' }),
  }))
  expect(http).toHaveBeenNthCalledWith(5, '/api/thermal/room-field?model=office', expect.anything())
})

it('keeps publication unavailable if the host omits the numerical review', async () => {
  http.mockResolvedValueOnce(answer({ ...job, summary, status: 'qualified' }))
  render(panel())
  click('Prepare study')
  await screen.findByText(/Numerical checks are missing/)
  expect(screen.queryByText('Publish to this copy')).toBeNull()
  expect(screen.getByText('Discard result')).toBeVisible()
})

it('refuses stale links and ignores late answers after switching revisions', async () => {
  let finish: (response: unknown) => void = () => undefined
  http.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const { rerender } = render(panel())
  await act(async () => { click('Prepare study') })
  expect(http).toHaveBeenCalledTimes(1)
  rerender(panel({ ...model, revision: asRevision(5) }))
  await act(async () => { finish(answer(review)) })
  expect(screen.getByRole('alert')).toHaveTextContent('different room or revision')
  expect(screen.queryByText('Approve and run')).toBeNull()
  expect(screen.queryByText('Prepare study')).toBeNull()
})

it('rejects a review for another room before showing an approval control', async () => {
  http.mockResolvedValueOnce(answer({ ...review, summary: { ...summary, spec: { ...summary.spec, spaceId: 's2' } } }))
  render(panel())
  click('Prepare study')
  await screen.findByText(/does not match the room/)
  expect(screen.queryByText('Approve and run')).toBeNull()
})

it('reopens a running study and permits cancellation without exposing a result', async () => {
  http.mockResolvedValueOnce(answer({ ...job, status: 'running' })).mockResolvedValueOnce(answer({ ...job, status: 'cancelled' }))
  render(panel())
  click('Prepare study')
  await screen.findByText('Cancel run')
  click('Cancel run')
  await screen.findByText('Study cancelled.')
  expect(http).toHaveBeenNthCalledWith(2, '/api/thermal/room-study?model=office',
    expect.objectContaining({ body: JSON.stringify({ action: 'cancel', jobId: 'j1' }) }))
  expect(screen.queryByText('Publish to this copy')).toBeNull()
})

it('shows the air volume and excluded solids before approval', async () => {
  http.mockResolvedValueOnce(answer({ ...review, summary: { ...summary,
    domainReview: { airVolumeM3: 17.25, fluidCells: 138, omittedGridPoints: 10 },
    domain: { footprintM: [[0,0],[4,0],[3,2],[0,2]], obstructions: [{ elementId: 'counter' }] },
  } }))
  render(panel())
  click('Prepare study')
  expect(await screen.findByText(/17.25 m³ of air · 138 fluid cells/)).toBeInTheDocument()
  expect(screen.getByText('counter')).toBeInTheDocument()
  fireEvent.click(screen.getByText('Room outline · 4 corners'))
  expect(screen.getByText(/3\.000, 2\.000/)).toBeVisible()
  expect(http).toHaveBeenCalledTimes(1)
})

it('shows the equipment and design shares before running the actual air loop', async () => {
  const airLoops = [{ handlerId: 'H1', name: 'Primary', vavId: 'Box1', ports: [
    { id: 'D1', kind: 'supply', share: 0.25 }, { id: 'D2', kind: 'supply', share: 0.75 },
    { id: 'R', kind: 'return', share: 1 },
  ] }]
  http.mockResolvedValueOnce(answer({ ...review, summary: { ...summary, hvacReview: { ...summary.hvacReview, airLoops } } }))
  render(panel())
  click('Prepare study')
  expect(await screen.findByText('Air handler H1 · VAV Box1')).toBeInTheDocument()
  expect(screen.getByText('D2 · supply · 75.0%')).toBeInTheDocument()
  expect(http).toHaveBeenCalledTimes(1)
})

const scheduleReview = {
  ...summary, spec: { ...summary.spec, withAirLoops: true, withOpenings: true },
  hvacReview: { ...summary.hvacReview, airLoops: [{ name: 'Serving loop', handlerId: 'ahu1', vavId: 'box1',
    ports: [{ id:'S', kind:'supply', share:1 },{ id:'R', kind:'return', share:1 }] }] },
  openings: ['door','window'].map((openingType,i) => ({
    elementId: i ? 'W4' : 'D3', openingType, operation: i ? 'slide' : 'swing', dischargeCoefficient: 0.6,
    schedule: [{ fraction: 0.006, travel: i ? 0.2 : 0.35, pressurePa: i ? 0.3 : -0.3, temperatureK:294 },
      { fraction:0, travel:0, pressurePa:0, temperatureK:294 }],
  })),
}
it('reviews the independent motion and free area on the same clock as the air handler', async () => {
  http.mockResolvedValueOnce(answer({ ...review, summary: scheduleReview }))
  render(panel())
  click('Prepare study')
  await screen.findByText(/Door D3/)
  fireEvent.click(screen.getByText(/Door D3/))
  fireEvent.click(screen.getByText(/Window W4/))
  expect(screen.getByText(/0.6% free area · 35% travel/)).toBeVisible()
  expect(screen.getByText(/0.6% free area · 20% travel/)).toBeVisible()
  expect(screen.getAllByText(/Interval 1 · 0% free area · 0% travel/)).toHaveLength(2)
  expect(screen.getByText(/VAV box1/)).toBeVisible()
  expect(http).toHaveBeenCalledTimes(1)
})

it('withholds approval for a missing interval in a mixed study', async () => {
  const openings = scheduleReview.openings.map(o => ({ ...o, schedule: o.schedule.slice(0,1) }))
  http.mockResolvedValueOnce(answer({ ...review, summary: { ...scheduleReview, openings } }))
  render(panel())
  click('Prepare study')
  await screen.findByText(/Review every door and window interval/)
  expect(screen.queryByLabelText('Operator key')).toBeNull()
})

const fittedReview = {
  ...scheduleReview,
  domain: { footprintM: [[0,0],[4,0],[2,2],[0,2]], obstructions: [] },
  domainReview: { airVolumeM3: 15, fluidCells: 120, omittedGridPoints: 2 },
  openings: scheduleReview.openings.map((o,i) => ({ ...o, fromM: [0,0], toM: [i ? Math.SQRT2 : 1,2],
    wallM: i ? [[3.5,0.5],[2.5,1.5]] : [[1,0],[2,0]] })),
}
it('shows the actual jamb locations and diagonal width before running', async () => {
  http.mockResolvedValueOnce(answer({ ...review, summary: fittedReview }))
  render(panel())
  click('Prepare study')
  fireEvent.click(await screen.findByText(/Window W4/))
  expect(screen.getByText(/3\.500, 0\.500.*2\.500, 1\.500/)).toBeVisible()
  expect(screen.getByText(/Width 1\.414 m/)).toBeVisible()
  expect(http).toHaveBeenCalledTimes(1)
})
it('withholds fitted approval for inconsistent jamb geometry', async () => {
  const openings = fittedReview.openings.map(o => ({ ...o, toM: [1,2] }))
  http.mockResolvedValueOnce(answer({ ...review, summary: { ...fittedReview, openings } }))
  render(panel())
  click('Prepare study')
  await screen.findByText(/Check every opening against the fitted room walls/)
  expect(screen.queryByLabelText('Operator key')).toBeNull()
})

it('names the physical questions before prepare and shows the matching private assumptions', async () => {
  const study = { start: 480, intervals: 12, withTurbulence: true, withHumidity: true, withSolar: true }
  const plan = { ...intent, study }
  window.history.replaceState(null, '', '#room-study=' + encodeURIComponent(JSON.stringify(plan)))
  http.mockResolvedValueOnce(answer({ ...review, summary: { ...summary, spec: { ...summary.spec, ...study },
    turbulence: { assumptions: 'Estimated inlet conditions' }, humidity: 'Well-mixed zone',
    solar: { scope: 'Closed glazing only' },
  } }))
  render(panel())
  expect(screen.getByText(/08:00–08:12 · 12 min/)).toBeTruthy()
  expect(http).not.toHaveBeenCalled()
  click('Prepare study')
  await screen.findByText(/Turbulent airflow · Estimated inlet conditions/)
  expect(screen.getByText(/Zone humidity · Well-mixed zone/)).toBeTruthy()
  expect(screen.getByText(/Solar gains · Closed glazing only/)).toBeTruthy()
  expect(http).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    body: JSON.stringify({ action: 'prepare', plan }),
  }))
})

it('prevents a default room response from silently replacing a longer solar study', async () => {
  const study = { start: 480, intervals: 8, withTurbulence: false, withHumidity: false, withSolar: true }
  window.history.replaceState(null, '', '#room-study=' + encodeURIComponent(JSON.stringify({ ...intent, study })))
  http.mockResolvedValueOnce(answer(review))
  render(panel())
  click('Prepare study')
  await screen.findByText(/does not match/)
  expect(screen.queryByRole('button', { name: 'Approve and run' })).toBeNull()
})
