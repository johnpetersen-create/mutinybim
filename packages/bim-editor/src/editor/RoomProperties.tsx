'use client'

import { ROOM_NAME_MAX_LENGTH, ROOM_NUMBER_MAX_LENGTH, type Command, type ModelState, type Room } from '@permitzip/bim-kernel'
import { useRef, useState, type FocusEvent, type FormEvent, type KeyboardEvent } from 'react'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '../ui/field'
import { Input } from '../ui/input'
import { Separator } from '../ui/separator'
import { isElementLockedInModel } from './selection-locks'

export interface RoomPropertiesProps {
  readonly model: ModelState
  readonly room: Room
  readonly canEdit: boolean
  readonly blockedReason: string
  readonly submit: (command: Command, label?: string) => string | null
}

/**
 * Editable Number and Name fields for a selected native room (`kind: 'room'`).
 * Commits through the kernel `edit_room` command on Enter or when focus leaves
 * the form, so editing Number, tabbing to Name, and pressing Enter lands as
 * one command and reverts in one Undo.
 */
export function RoomProperties({ model, room, canEdit, blockedReason, submit }: RoomPropertiesProps) {
  const formRef = useRef<HTMLFormElement | null>(null)
  const [numberText, setNumberText] = useState(room.number)
  const [nameText, setNameText] = useState(room.name)
  const [syncedNumber, setSyncedNumber] = useState(room.number)
  const [syncedName, setSyncedName] = useState(room.name)
  const [error, setError] = useState<string | null>(null)

  if (syncedNumber !== room.number || syncedName !== room.name) {
    setSyncedNumber(room.number)
    setSyncedName(room.name)
    setNumberText(room.number)
    setNameText(room.name)
    setError(null)
  }

  const locked = isElementLockedInModel(model, room)
  const disabled = !canEdit || locked
  const disabledReason = !canEdit ? blockedReason : locked ? 'This room is locked. Unlock it first.' : undefined

  const commit = () => {
    if (disabled) return
    const nextNumber = numberText.trim()
    const nextName = nameText.trim()
    const numberChanged = nextNumber !== room.number
    const nameChanged = nextName !== room.name
    if (!numberChanged && !nameChanged) {
      setNumberText(room.number)
      setNameText(room.name)
      setError(null)
      return
    }
    if (nextName === '') {
      setError('Room name cannot be empty.')
      return
    }
    const command: Command = {
      type: 'edit_room',
      roomId: room.id,
      ...(numberChanged ? { number: nextNumber } : {}),
      ...(nameChanged ? { name: nextName } : {}),
    }
    const label = numberChanged && !nameChanged ? 'Renumber room' : 'Rename room'
    const refusal = submit(command, label)
    if (refusal) {
      setError(refusal)
      return
    }
    setNumberText(nextNumber)
    setNameText(nextName)
    setError(null)
  }

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    commit()
  }

  const onBlur = (e: FocusEvent<HTMLFormElement>) => {
    if (formRef.current && e.relatedTarget instanceof Node && formRef.current.contains(e.relatedTarget)) return
    commit()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      setNumberText(room.number)
      setNameText(room.name)
      setError(null)
      e.currentTarget.blur()
    }
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} onBlur={onBlur} className="flex min-w-0 flex-col gap-2" data-testid="room-properties">
      <Separator />
      <FieldGroup className="min-w-0 gap-2">
        <Field>
          <FieldLabel htmlFor="room-number">Number</FieldLabel>
          <Input
            id="room-number"
            aria-label="Room number"
            data-testid="room-number-input"
            maxLength={ROOM_NUMBER_MAX_LENGTH}
            value={numberText}
            disabled={disabled}
            title={disabledReason}
            aria-invalid={error !== null}
            onChange={(e) => {
              setNumberText(e.target.value)
              if (error) setError(null)
            }}
            onKeyDown={onKeyDown}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="room-name">Name</FieldLabel>
          <Input
            id="room-name"
            aria-label="Room name"
            data-testid="room-name-input"
            maxLength={ROOM_NAME_MAX_LENGTH}
            value={nameText}
            disabled={disabled}
            title={disabledReason}
            aria-invalid={error !== null}
            onChange={(e) => {
              setNameText(e.target.value)
              if (error) setError(null)
            }}
            onKeyDown={onKeyDown}
          />
          {disabledReason ? <FieldDescription data-testid="room-properties-blocked">{disabledReason}</FieldDescription> : null}
        </Field>
      </FieldGroup>
      {error ? (
        <p className="text-xs text-danger-600" role="alert" data-testid="room-properties-error">
          {error}
        </p>
      ) : null}
      <button type="submit" className="sr-only" tabIndex={-1} disabled={disabled}>
        Save room
      </button>
    </form>
  )
}
