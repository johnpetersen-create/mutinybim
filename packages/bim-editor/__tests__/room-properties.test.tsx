import { fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_SETTINGS, asElementId, asRevision, type Command, type ModelState, type Room } from '@permitzip/bim-kernel'
import { RoomProperties } from '../src/editor/RoomProperties'
import { selectionRows } from '../src/editor/selection-rows'

function makeRoom(overrides: Partial<Room> = {}): Room {
  return {
    id: asElementId('rm-101'),
    kind: 'room',
    version: 1,
    authoredRev: {},
    partition: { level: 'Level 1', zone: 'Z1', discipline: 'architecture' },
    number: '101',
    name: 'Office',
    outline: [
      { x: 0, y: 0 },
      { x: 4000, y: 0 },
      { x: 4000, y: 3000 },
      { x: 0, y: 3000 },
    ],
    areaSqM: 12,
    ...overrides,
  }
}

function makeModel(room: Room): ModelState {
  return {
    modelId: 'test-room-ui',
    revision: asRevision(1),
    elements: { [room.id]: room },
    connections: [],
    settings: DEFAULT_SETTINGS,
  }
}

describe('RoomProperties (#4526)', () => {
  it('formats room title and area in selectionRows', () => {
    const room = makeRoom()
    expect(selectionRows(room, 'imperial')).toEqual({
      title: '101 Office',
      rows: [
        ['Area', '129 sq ft'],
        ['Element', 'rm-101'],
      ],
    })
    expect(selectionRows(room, 'metric')).toEqual({
      title: '101 Office',
      rows: [
        ['Area', '12.00 m²'],
        ['Element', 'rm-101'],
      ],
    })
  })

  it('commits number-only, name-only, and combined number+name edits as one edit_room command and follows Undo', () => {
    const room = makeRoom()
    const model = makeModel(room)
    const submit = jest.fn<string | null, [Command, string?]>(() => null)

    const view = render(
      <RoomProperties model={model} room={room} canEdit blockedReason="Read-only" submit={submit} />,
    )

    const numberInput = screen.getByTestId('room-number-input')
    const nameInput = screen.getByTestId('room-name-input')
    expect(numberInput).toHaveValue('101')
    expect(nameInput).toHaveValue('Office')

    // Edit number, tab into name (stays inside form -> no intermediate commit), edit name, then submit form -> ONE edit_room command
    fireEvent.change(numberInput, { target: { value: '102' } })
    fireEvent.blur(numberInput, { relatedTarget: nameInput })
    expect(submit).not.toHaveBeenCalled()

    fireEvent.change(nameInput, { target: { value: 'Meeting room' } })
    fireEvent.submit(screen.getByTestId('room-properties'))
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenLastCalledWith(
      { type: 'edit_room', roomId: 'rm-101', number: '102', name: 'Meeting room' },
      'Rename room',
    )

    // Re-render with updated room, then simulate Undo back to original number & name
    const updated = makeRoom({ version: 2, number: '102', name: 'Meeting room' })
    view.rerender(<RoomProperties model={makeModel(updated)} room={updated} canEdit blockedReason="Read-only" submit={submit} />)
    expect(numberInput).toHaveValue('102')
    expect(nameInput).toHaveValue('Meeting room')

    const undone = makeRoom({ version: 3, number: '101', name: 'Office' })
    view.rerender(<RoomProperties model={makeModel(undone)} room={undone} canEdit blockedReason="Read-only" submit={submit} />)
    expect(numberInput).toHaveValue('101')
    expect(nameInput).toHaveValue('Office')

    // Blur outside after editing number only commits number-only edit_room
    fireEvent.change(numberInput, { target: { value: '108' } })
    fireEvent.blur(numberInput, { relatedTarget: null })
    expect(submit).toHaveBeenCalledTimes(2)
    expect(submit).toHaveBeenLastCalledWith(
      { type: 'edit_room', roomId: 'rm-101', number: '108' },
      'Renumber room',
    )
  })

  it('refuses blank room name, shows kernel refusals, skips unchanged blurs, and reverts on Escape', () => {
    const room = makeRoom()
    const model = makeModel(room)
    const submit = jest.fn<string | null, [Command, string?]>(() => 'Refused by server')

    render(<RoomProperties model={model} room={room} canEdit blockedReason="Read-only" submit={submit} />)

    const numberInput = screen.getByTestId('room-number-input')
    const nameInput = screen.getByTestId('room-name-input')

    // Unchanged blur does not submit
    fireEvent.blur(numberInput, { relatedTarget: null })
    expect(submit).not.toHaveBeenCalled()

    // Empty name shows validation alert and does not submit
    fireEvent.change(nameInput, { target: { value: '   ' } })
    fireEvent.submit(screen.getByTestId('room-properties'))
    expect(submit).not.toHaveBeenCalled()
    expect(screen.getByTestId('room-properties-error')).toHaveTextContent('Room name cannot be empty.')

    // Escape restores original values and clears error
    fireEvent.keyDown(nameInput, { key: 'Escape' })
    expect(nameInput).toHaveValue('Office')
    expect(screen.queryByTestId('room-properties-error')).toBeNull()

    // Kernel refusal is shown inline
    fireEvent.change(nameInput, { target: { value: 'Studio' } })
    fireEvent.submit(screen.getByTestId('room-properties'))
    expect(submit).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('room-properties-error')).toHaveTextContent('Refused by server')
  })

  it('disables inputs in read-only mode and when the room is locked', () => {
    const room = makeRoom()
    const submit = jest.fn(() => null)
    const view = render(
      <RoomProperties model={makeModel(room)} room={room} canEdit={false} blockedReason="Viewer mode" submit={submit} />,
    )
    expect(screen.getByTestId('room-number-input')).toBeDisabled()
    expect(screen.getByTestId('room-name-input')).toBeDisabled()
    expect(screen.getByTestId('room-properties-blocked')).toHaveTextContent('Viewer mode')

    const lockedRoom = makeRoom({ locked: { state: 'pinned', reason: 'Issued' } })
    view.rerender(<RoomProperties model={makeModel(lockedRoom)} room={lockedRoom} canEdit blockedReason="Viewer mode" submit={submit} />)
    expect(screen.getByTestId('room-number-input')).toBeDisabled()
    expect(screen.getByTestId('room-name-input')).toBeDisabled()
    expect(screen.getByTestId('room-properties-blocked')).toHaveTextContent('This room is locked. Unlock it first.')
  })
})
