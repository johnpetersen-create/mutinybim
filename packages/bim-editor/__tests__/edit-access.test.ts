/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { createElement } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { ConnectionStatusChip } from '../src/editor/connection-status/ConnectionStatusChip'
import { editAccess } from '../src/editor/edit-access'
import { ModelSession } from '../src/editor/model-session'
import { AWAITING_WRITE_ACCESS, MODEL_VIEW_ONLY } from '../src/editor/operator-messages'

const open = { status: 'live', model: true, problem: null, live: true, requireWriteGrant: false, editPaused: null } as const

test('someone the server lets only view can edit nothing, on every host', () => {
  for (const requireWriteGrant of [false, true]) {
    expect(editAccess({ ...open, requireWriteGrant })).toMatchObject({ canEdit: true })
    expect(editAccess({ ...open, requireWriteGrant, editPaused: MODEL_VIEW_ONLY })).toEqual({ canEdit: false, blockedReason: MODEL_VIEW_ONLY })
    // Also while their line is down, when the page would otherwise keep edits to send later.
    expect(editAccess({ ...open, requireWriteGrant, status: 'offline', editPaused: MODEL_VIEW_ONLY }).canEdit).toBe(false)
  }
})

test('an editor whose line is down keeps editing, except where the host waits for the server', () => {
  const down = { ...open, status: 'offline', editPaused: 'Reconnecting' } as const
  expect(editAccess(down).canEdit).toBe(true)
  expect(editAccess({ ...down, requireWriteGrant: true })).toEqual({ canEdit: false, blockedReason: 'Reconnecting' })
  expect(editAccess({ ...open, live: false, requireWriteGrant: true })).toEqual({ canEdit: false, blockedReason: AWAITING_WRITE_ACCESS })
})

test('nothing can be edited without a model, a live project or access to it', () => {
  expect(editAccess({ ...open, model: false })).toEqual({ canEdit: false, blockedReason: 'Connecting to the model server…' })
  expect(editAccess({ ...open, status: 'read_only' }).blockedReason).toContain("isn't connected for this project")
  expect(editAccess({ ...open, status: 'denied' }).blockedReason).toContain("don't have editing access")
})

test('the session says so as soon as the server does, and sends no edit', () => {
  const session = new ModelSession(document.createElement('div'), { id: 'casey', name: 'Casey', kind: 'human' }, {} as ConstructorParameters<typeof ModelSession>[2], async () => null)
  const submit = jest.fn(() => ({ ok: true, idempotencyKey: 'k' }))
  Object.assign(session, { client: { submit, saveState: () => ({ pending: 0 }) }, status: 'live', accepted: {} })
  expect(session.editPausedReason()).toBeNull()
  expect(session.canEdit()).toBe(true)
  Object.assign(session, { copyCanWrite: false })
  expect(session.editPausedReason()).toBe(MODEL_VIEW_ONLY)
  expect(session.canEdit()).toBe(false)
  expect(session.submitCommand({ type: 'delete_elements', ids: [], policy: 'cascade' })).not.toBeNull()
  expect(submit).not.toHaveBeenCalled()
})

test('the chip says who can let them edit, and offers no retry that would not help', () => {
  const chip = (editPaused: string | null, status: 'live' | 'offline' = 'live') => createElement(ConnectionStatusChip, {
    status, problem: null, editPaused, onRetry: () => {}, save: { pending: 0, retrying: 0, message: null },
  })
  const view = render(chip(MODEL_VIEW_ONLY))
  fireEvent.click(screen.getByTestId('connection-status-chip'))
  expect(screen.getByTestId('building-model-save-state')).toHaveTextContent(MODEL_VIEW_ONLY)
  expect(screen.getByTestId('connection-status-detail')).toHaveTextContent('owner can let you edit')
  expect(screen.queryByTestId('connection-status-retry')).not.toBeInTheDocument()
  view.rerender(chip(MODEL_VIEW_ONLY, 'offline'))
  expect(screen.getByTestId('connection-status-retry')).toBeInTheDocument()
})
