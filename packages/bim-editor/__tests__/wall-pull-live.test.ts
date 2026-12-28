/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions":["node","node-addons"]}
 */
// SPDX-License-Identifier: Apache-2.0
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { waitFor } from '@testing-library/react'
import * as kernel from '@permitzip/bim-kernel'
import * as sync from '@permitzip/bim-sync'
import { HOLLOW_METAL_DEFAULT, hollowMetalDetail, hollowMetalOpeningType, hollowMetalWallChange, readHollowMetal } from '@permitzip/bim-pack-architecture'
import { installFirstPartyAddOns } from '../../bim-first-party/src/index'
import { SHOWCASE_HOLLOW_METAL, showcaseHollowMetalSheet } from '../../bim-first-party/src/seed/showcase-hollow-metal'
import { ModelSession, type SessionEvents } from '../src/editor/model-session'
import { pinWalkWallPull } from '../src/editor/wall-change-revision'

const a: kernel.Actor = { id: 'pull-a', name: 'A', kind: 'human' }
const b: kernel.Actor = { id: 'pull-b', name: 'B', kind: 'human' }
const opening = { ...HOLLOW_METAL_DEFAULT, wall: { ...HOLLOW_METAL_DEFAULT.wall, thicknessMm: 124 } }
const { wall, opening: { partId } } = SHOWCASE_HOLLOW_METAL

function frameThickness(model: kernel.ModelState, id: string) {
  const placed = model.elements[id]
  const type = placed?.kind === 'part' ? model.elements[placed.typeId] : undefined
  if (type?.kind !== 'part_type') throw Error('Missing frame ' + id)
  const read = readHollowMetal(type.definition)
  if (!read.ok) throw Error(read.problems.join(' '))
  return read.detail.opening.wall.thicknessMm
}

function pull(session: ModelSession, count: number) {
  const model = session.confirmedModel()!
  const change = pinWalkWallPull(hollowMetalWallChange(model, wall, 190), model.revision, session.syncChannel())
  if (!change.ok) throw Error(change.problems.join(' '))
  expect(change.frames).toHaveLength(count)
  return change.command
}

test('two live editors reject a stale pull, retry with both frames, and undo only that pull', async () => {
  installFirstPartyAddOns()
  const modelId = 'g460-live'
  const blank = { modelId, revision: kernel.asRevision(0), elements: {}, connections: [], settings: kernel.DEFAULT_SETTINGS }
  const level = kernel.planCommit(blank, [], { actor: a, baseRevision: blank.revision, idempotencyKey: 'level',
    command: kernel.commandSchema.parse({ type: 'create_level', levelId: 'L1', name: 'Level 1', elevationMm: 0 }) }, () => '2026-12-27T00:00:00Z')
  if (!level.ok) throw Error(level.error.message)
  const sessions = new Map([['test-a', a], ['test-b', b]])
  const { hub, sequencer, store } = (await sync.InMemoryBranchHost.start(level.model, {
    authorize: async hello => {
      const actor = sessions.get(hello.token ?? '')
      if (!actor || actor.id !== hello.actor.id) return { ok: false, reason: 'Unknown test session' }
      return { ok: true, principal: { actorId: actor.id, canWrite: true } }
    },
  })).main
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Missing loopback port')
  // Test admission only. Both sessions use the editor's socket, sync client and real branch authority.
  let paused = false
  const held: (() => void)[] = []
  const resume = () => {
    paused = false
    for (const send of held.splice(0)) send()
  }
  server.on('connection', (socket, request) => {
    const actor = request.url?.split('?')[0] === '/' + a.id ? a : b
    const conn = { id: request.url!, send(data: string) {
      if (paused && actor === a) held.push(() => socket.send(data))
      else socket.send(data)
    } }
    hub.join(conn)
    // As on the dev server, await hello authorization before processing presence or commands.
    let queue = Promise.resolve()
    socket.on('message', raw => { queue = queue.then(() => hub.handle(conn, raw.toString())) })
    socket.on('close', () => { void queue.then(() => hub.leave(conn)) })
  })
  const addressFor = (actor: kernel.Actor) => 'ws://127.0.0.1:' + address.port + '/' + actor.id
  const editor = (actor: kernel.Actor) => {
    const events: SessionEvents = {
      onPhase: jest.fn(), onReferenceLoaded: jest.fn(), onReferenceRemoved: jest.fn(), onModel: jest.fn(),
      onStatus: jest.fn(), onSaveState: jest.fn(), onPresence: jest.fn(), onActivity: jest.fn(),
      onProblem: jest.fn(), onSelection: jest.fn(), onStats: jest.fn(),
    }
    const session = new ModelSession(document.createElement('div'), actor, events, async () => actor === a ? 'test-a' : 'test-b')
    // Skip starting WebGL. reconnect opens the same line used by the viewer.
    Object.assign(session, { kernel, syncModule: sync })
    expect(session.reconnect({ modelId, url: addressFor(actor) })).toBeNull()
    return session
  }
  const first = editor(a), second = editor(b)
  const seen = (session: ModelSession, revision: number) =>
    waitFor(() => expect(session.confirmedModel()?.revision).toBe(revision), { timeout: 10000 })
  try {
    await Promise.all([seen(first, 1), seen(second, 1)])
    for (const command of showcaseHollowMetalSheet(opening)) {
      expect(await first.submitAndHear(command)).toBeNull()
      if (command.type === 'place_part' && command.partId === partId) break
    }
    const before = first.confirmedModel()!, existing = before.elements[partId]
    if (existing?.kind !== 'part') throw Error('Missing initial door')
    await seen(second, before.revision)
    const door = first.undoState().undo
    expect(door).toBeTruthy()
    const stale = pull(first, 1)
    const reservation = first.reservePendingEdit()
    expect(first.undo()).toMatch(/still saving/)
    expect(first.redo()).toMatch(/still saving/)
    // B saves a frame while A is still looking at the one-frame revision.
    paused = true
    const detail = hollowMetalDetail({ ...opening, mark: 'HM-2' })
    if (!detail.ok) throw Error(detail.problems.join(' '))
    const placement = kernel.commandSchema.parse({ type: 'place_part', partId: 'second-frame', typeId: 'second-frame-type',
      partType: hollowMetalOpeningType(detail.detail), levelId: 'L1', rotationDeg: existing.rotationDeg, mark: 'HM-2',
      position: { x: existing.position.x + 1100, y: existing.position.y } })
    expect(await second.submitAndHear(placement)).toBeNull()
    expect(first.confirmedModel()?.revision).toBe(before.revision)
    const rejected = first.submitAndHear(stale)
    reservation.release()
    expect(first.undo()).toMatch(/still saving/)
    resume()
    expect(await rejected).toMatch(/previewed at Rev/)
    await seen(first, before.revision + 1)
    expect(first.undoState().undo).toBe(door)
    expect((await sequencer.head()).revision).toBe(before.revision + 1)

    // B sees the committed retry while A's acknowledgement is in flight.
    paused = true
    const retry = pull(first, 2)
    const saved = first.submitAndHear(retry)
    await seen(second, before.revision + 2)
    expect(first.undo()).toMatch(/still saving/)
    resume()
    expect(await saved).toBeNull()
    expect(first.undoState().undo).toMatch(/HM-1, HM-2/)
    const check = async (size: number) => {
      const head = await sequencer.head()
      expect(head.elements[wall]).toMatchObject({ thickness: size })
      for (const id of [partId, 'second-frame']) expect(frameThickness(head, id)).toBe(size)
      for (const session of [first, second]) expect(kernel.canonicalJson(session.confirmedModel())).toEqual(kernel.canonicalJson(head))
    }
    await check(190)
    expect(first.undo()).toBeNull()
    await Promise.all([seen(first, before.revision + 3), seen(second, before.revision + 3)])
    expect(first.undoState().undo).toBe(door)
    await check(124)

    // The same revision on a replaced copy must reject the old plan even before
    // either editor hears about the replacement. Reconnect and explicitly replan.
    const earlier = pull(first, 2)
    const snapshot = store.headWithHistory()
    await sequencer.serialize(() => store.replaceBranchState(snapshot.head, snapshot.history))
    const fresh = await sequencer.headSnapshot()
    expect(fresh.copyGeneration).toBeDefined()
    expect(fresh.copyGeneration).not.toBe(earlier.exactCopy?.generation)
    expect(await first.submitAndHear(earlier)).toMatch(/another copy/)
    await check(124)
    for (const [editor, actor] of [[first, a], [second, b]] as const) {
      expect(editor.reconnect({ modelId, url: addressFor(actor) + '?fresh' })).toBeNull()
      await seen(editor, snapshot.head.revision)
      expect(editor.syncChannel()?.confirmedCopyGeneration()).toBe(fresh.copyGeneration)
    }
    expect(await first.submitAndHear(earlier)).toMatch(/another copy/)
    const replanned = pull(first, 2)
    expect(replanned.expectedRevision).toBe(earlier.expectedRevision)
    expect(replanned.exactCopy?.generation).toBe(fresh.copyGeneration)
    expect(await first.submitAndHear(replanned)).toBeNull()
    await seen(second, snapshot.head.revision + 1)
    await check(190)
  } finally {
    first.dispose()
    second.dispose()
    for (const client of server.clients) client.terminate()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}, 60000)
