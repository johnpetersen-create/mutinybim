import type { UsableSourceRow } from "@permitzip/bim-pack/runtime";
import { hostLineOf, isOpeningAccessory, levelOf, ridesOf } from "@permitzip/bim-kernel";
import { verticalSectionalTrack } from "./opening-dimensions";
import { DOOR_OPERATIONS } from "./parameters";
import { doorLeafSweeps, resolveDoorOperation } from "./graphics";

/**
 * Doors people open while walking. The same use works the leaf motions on
 * the body and the overhead tracks. Leave unknown operations alone.
 */

/** How long a hand takes to reach the handle and turn it before the leaf moves, and the leaf to swing. */
const REACH_SECONDS = 0.34;
const SWING_SECONDS = 0.6;
/** A leaf doesn't shut on a person this close to it. */
const CLEAR_MM = 720;
/** A door wider than this is used from anywhere along it. */
const WIDE_MM = 1600;
/** How far off the wall a part put on a door can be inserted: the door's own hardware, and nothing across the room. */
const ON_WALL_MM = 600;

export const ARCHITECTURE_USABLES: UsableSourceRow = {
  id: "architecture.doors",
  label: "Doors",
  kinds: ["opening"],
  classes: ["arch.door"],
  /**
   * A part made for an opening, or whose type says how it goes along, that is
   * put on the door's own wall at the door. Told from its type and where it is
   * put, so a part mounted there with neither stays where it is.
   */
  carries(door, part, elements) {
    if (door.kind !== "opening" || door.openingType !== "door") return false;
    const type = elements[part.typeId];
    if (type?.kind !== "part_type" || !(ridesOf(type.definition) || isOpeningAccessory(type.definition))) return false;
    const host = elements[door.hostId];
    const wall = host && hostLineOf(host, elements);
    if (!wall) return false;
    // The same place on another floor is another door's.
    if (part.host?.kind === "wall_face" ? part.host.elementId !== door.hostId : part.levelId !== levelOf(elements, door)?.id) return false;
    const dx = wall.end.x - wall.start.x;
    const dy = wall.end.y - wall.start.y;
    const length = Math.hypot(dx, dy) || 1;
    const px = part.position.x - door.position.x;
    const py = part.position.y - door.position.y;
    return Math.abs(px * dx + py * dy) / length <= door.width / 2 && Math.abs(py * dx - px * dy) / length <= ON_WALL_MM;
  },
  ofElement(door, elements) {
    if (door.kind !== "opening" || door.openingType !== "door") return [];
    const host = elements[door.hostId];
    const wall = host && hostLineOf(host, elements);
    if (!wall) return [];
    const dx = wall.end.x - wall.start.x;
    const dy = wall.end.y - wall.start.y;
    const length = Math.hypot(dx, dy);
    const operation = resolveDoorOperation(door, elements);
    const sweeps = doorLeafSweeps(door, elements) ?? [];
    if (!length || !DOOR_OPERATIONS.some(op => op === operation)
      || operation === "REVOLVING" || operation === "USERDEFINED" || operation === "NOTDEFINED") return [];
    const along = { x: dx / length, y: dy / length };
    const foot = { x: door.position.x, y: door.position.y };
    const sectional = door.classId === "arch.sectional_door";
    return [{
      id: "door",
      name: "Door",
      trigger: "use",
      states: [{ name: "Closed", action: "Close door", values: { open: 0 } }, { name: "Open", action: "Open door", values: { open: 1 } }],
      delaySeconds: REACH_SECONDS,
      seconds: SWING_SECONDS,
      clearMm: CLEAR_MM,
      aim: {
        missMm: 800,
        standoffMm: 250,
        // Its tracks run back into the room, so the middle of its drawing is off the wall.
        ...(sectional ? { at: foot } : {}),
        ...(door.width > WIDE_MM ? { span: { along, halfMm: door.width / 2 } } : {}),
      },
      mover: "door",
      how: {
        ...(sectional && verticalSectionalTrack(door, elements) ? { straightLiftMm: door.height } : {}),
        operation, sectional, along, foot, widthMm: door.width, heightMm: door.height,
        sweeps: sweeps.map(({ hinge, toward, out, r }) => ({ hinge: { x: hinge.x, y: hinge.y }, toward: { x: toward.x, y: toward.y }, out: { x: out.x, y: out.y }, r })),
      },
    }];
  },
};
