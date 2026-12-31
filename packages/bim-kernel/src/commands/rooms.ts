import { z } from "zod";
import { finish, guard, refuse, type AuthoredWrite, type ExecuteResult, type IntentPredicate } from "../command-core";
import { ELEMENT_ID_MAX_LENGTH } from "../ids";
import { TrackedReader } from "../model";
import { draftElements } from "../store";
import { strictCommands } from "../strict-commands";
import { asElementId, type ModelState, type Room } from "../types";

/**
 * In-place updates to a room's number and name. Preserves the room's id,
 * outline, area, tags, hosted references, and history so plan changes can be
 * followed without deleting and recreating the room.
 *
 * Duplicate room numbers on one level are intentionally permitted here (left to
 * model checks) so renumbering passes and multi-room number swaps can land in
 * one atomic batch and undo in one step.
 */

export const ROOM_NUMBER_MAX_LENGTH = 40;
export const ROOM_NAME_MAX_LENGTH = 120;

const idSchema = z.string().min(1).max(ELEMENT_ID_MAX_LENGTH);

export const roomCommandSchemas = strictCommands([
  z.object({
    type: z.literal("edit_room"),
    /** The room to renumber or rename in place. */
    roomId: idSchema,
    /** New room number (trimmed; empty string clears the number). Omit to keep the current number. */
    number: z.string().trim().max(ROOM_NUMBER_MAX_LENGTH).optional(),
    /** New room name (trimmed, non-empty). Omit to keep the current name. */
    name: z.string().trim().min(1).max(ROOM_NAME_MAX_LENGTH).optional(),
  }),
]);

export type RoomCommand = z.infer<(typeof roomCommandSchemas)[number]>;

export function isRoomCommand(command: { readonly type: string }): command is RoomCommand {
  return command.type === "edit_room";
}

function roomLabel(room: Pick<Room, "id" | "number" | "name">): string {
  return [room.number, room.name].filter((s) => s.trim() !== "").join(" ") || room.id;
}

export function executeRoomCommand(model: ModelState, command: RoomCommand): ExecuteResult {
  return guard(() => {
    const reader = new TrackedReader(model);
    const roomId = asElementId(command.roomId);
    const existing = reader.find(roomId);
    if (!existing) refuse("element_not_found", `There is no room ${command.roomId}`, [roomId]);
    if (existing.kind !== "room") {
      refuse("wrong_kind", `${command.roomId} is a ${existing.kind.replace(/_/g, " ")}, not a room`, [roomId]);
    }
    if (command.number === undefined && command.name === undefined) {
      refuse("invalid_value", `Send a new number, a new name, or both for room ${existing.id}`, [existing.id]);
    }
    const nextNumber = command.number !== undefined ? command.number.trim() : existing.number;
    const nextName = command.name !== undefined ? command.name.trim() : existing.name;
    if (command.name !== undefined && nextName === "") {
      refuse("invalid_value", `Room ${existing.id} name cannot be empty`, [existing.id]);
    }
    if (nextNumber.length > ROOM_NUMBER_MAX_LENGTH) {
      refuse("invalid_value", `Room ${existing.id} number must be ${ROOM_NUMBER_MAX_LENGTH} characters or fewer`, [existing.id]);
    }
    if (nextName.length > ROOM_NAME_MAX_LENGTH) {
      refuse("invalid_value", `Room ${existing.id} name must be ${ROOM_NAME_MAX_LENGTH} characters or fewer`, [existing.id]);
    }
    const numberChanged = nextNumber !== existing.number;
    const nameChanged = nextName !== existing.name;
    if (!numberChanged && !nameChanged) {
      refuse("invalid_value", `Nothing to change: room ${existing.id} (${roomLabel(existing)}) already reads that way`, [existing.id]);
    }
    const working = draftElements(model.elements);
    const next: Room = { ...existing, number: nextNumber, name: nextName };
    working[existing.id] = next;
    const authored: AuthoredWrite[] = [];
    if (numberChanged) authored.push({ elementId: existing.id, field: "number", value: nextNumber });
    if (nameChanged) authored.push({ elementId: existing.id, field: "name", value: nextName });
    const intentsFor = (): IntentPredicate[] =>
      authored.map((write) => ({ kind: "field_equals" as const, elementId: write.elementId, field: write.field, value: write.value }));
    const verb = numberChanged && !nameChanged ? "Renumbered" : "Renamed";
    const summary = [`${verb} room ${roomLabel(existing)} to ${roomLabel(next)}`];
    return finish(reader, working, [existing.id], authored, intentsFor, { summary });
  });
}
