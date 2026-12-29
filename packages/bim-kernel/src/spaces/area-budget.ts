import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { z } from "zod";

/** Within this many mm² a sum of targets fits the floor: float sums of stored edges. */
const AREA_TOLERANCE_MM2 = 1;
const MAX_TARGETS = 64;
const area = (mm2: number): Measure => measure("area", mm2, "mm2");

/** Target areas for named rooms or spaces on one slab, plus area held back on purpose. */
export interface FloorAreaBudgetInput {
  /** One target per room or space, in any area unit. */
  readonly targets: readonly { readonly roomId: string; readonly area: Measure }[];
  /** Area kept free on purpose, such as for growth. It counts against the floor. */
  readonly reserve?: Measure;
}

export interface FloorAreaBudgetRoom {
  readonly roomId: string;
  readonly target?: Measure;
  /** The room's own modeled area on the solid slab. Where two rooms overlap, each counts the shared part. */
  readonly modelled?: Measure;
  /** Modeled less target, when both are known. Positive: the room is larger than its target. */
  readonly difference?: Measure;
}

/**
 * The slab's net plan area set against stated targets and a reserve.
 * `over_allocated`: the targets and reserve need more than the floor has.
 * `underdetermined`: a checked room has no target, or a target names a room
 * that was not checked on this slab, so the balance is not known.
 */
export interface FloorAreaBudget {
  readonly status: "within" | "over_allocated" | "underdetermined";
  readonly floorArea: Measure;
  readonly targetArea: Measure;
  readonly reserve: Measure;
  /** Floor less targets less reserve: what is left for circulation, walls and anything without a target. Negative when over allocated. */
  readonly unprogrammedArea: Measure;
  readonly rooms: readonly FloorAreaBudgetRoom[];
  readonly roomsWithoutTarget: readonly string[];
  readonly targetsWithoutRoom: readonly string[];
  readonly reasons: readonly string[];
}

/** Measures already hold SI values. An extra unit would be ignored and could turn square feet into square metres. */
const areaMeasureSchema = z.looseObject({
  kind: z.literal("area"), value: z.number().nonnegative(),
  unit: z.undefined().optional(), units: z.undefined().optional(),
});

function areaMm2(input: unknown): number | undefined {
  const parsed = areaMeasureSchema.safeParse(input);
  if (!parsed.success) return undefined;
  const mm2 = measureIn(parsed.data, "mm2");
  return Number.isFinite(mm2) ? mm2 : undefined;
}

/** Why a budget cannot be read, or undefined. The budget can come from a script, so its shape is checked here. */
export function floorAreaBudgetProblem(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return "Give the budget as { targets, reserve }.";
  const targets: unknown = Reflect.get(input, "targets");
  const reserve: unknown = Reflect.get(input, "reserve");
  if (!Array.isArray(targets)) return "Give the budget's targets as a list of { roomId, area }.";
  if (targets.length > MAX_TARGETS) return `Give no more than ${MAX_TARGETS} targets.`;
  const seen = new Set<string>();
  let totalMm2 = 0;
  for (const target of targets) {
    const roomId: unknown = typeof target === "object" && target !== null ? Reflect.get(target, "roomId") : undefined;
    if (typeof roomId !== "string" || roomId === "") return "Each target needs the roomId of a room or space.";
    if (seen.has(roomId)) return `${roomId} has two targets. Give one.`;
    seen.add(roomId);
    const mm2 = areaMm2(Reflect.get(target, "area"));
    if (mm2 === undefined) return `The target for ${roomId} must be an area of zero or more.`;
    totalMm2 += mm2;
  }
  const reserveMm2 = reserve === undefined ? 0 : areaMm2(reserve);
  if (reserveMm2 === undefined) return "The reserve must be an area of zero or more.";
  if (!Number.isFinite(totalMm2 + reserveMm2)) return "The total area of the targets and reserve is too large. Check the values and units.";
  return undefined;
}

/** Areas in mm². `roomMm2` holds each checked room's own area on the slab. Call only with an input that has no problem. */
export function floorAreaBudget(input: FloorAreaBudgetInput, floorMm2: number, roomMm2: ReadonlyMap<string, number>): FloorAreaBudget {
  const targets = new Map(input.targets.map((t) => [t.roomId, measureIn(t.area, "mm2")]));
  const targetMm2 = [...targets.values()].reduce((sum, mm2) => sum + mm2, 0);
  const reserveMm2 = input.reserve ? measureIn(input.reserve, "mm2") : 0;
  const unprogrammedMm2 = floorMm2 - targetMm2 - reserveMm2;
  const ids = [...new Set([...roomMm2.keys(), ...targets.keys()])].sort();
  const rooms = ids.map((roomId): FloorAreaBudgetRoom => {
    const target = targets.get(roomId), modelled = roomMm2.get(roomId);
    return {
      roomId,
      ...(target === undefined ? {} : { target: area(target) }),
      ...(modelled === undefined ? {} : { modelled: area(modelled) }),
      ...(target === undefined || modelled === undefined ? {} : { difference: area(modelled - target) }),
    };
  });
  const roomsWithoutTarget = ids.filter((id) => roomMm2.has(id) && !targets.has(id));
  const targetsWithoutRoom = ids.filter((id) => targets.has(id) && !roomMm2.has(id));
  const reasons: string[] = [];
  let status: FloorAreaBudget["status"] = "within";
  // Too little floor is known even while some targets are missing.
  if (unprogrammedMm2 < -AREA_TOLERANCE_MM2) {
    status = "over_allocated";
    reasons.push("The targets and reserve need more area than the slab has. Lower a target or the reserve, or check a larger slab.");
  }
  if (roomsWithoutTarget.length || targetsWithoutRoom.length) {
    if (status === "within") status = "underdetermined";
    if (roomsWithoutTarget.length) reasons.push(`Give a target to ${roomsWithoutTarget.join(", ")}, or leave it out of the rooms checked.`);
    if (targetsWithoutRoom.length) reasons.push(`No checked room on this slab has the target for ${targetsWithoutRoom.join(", ")}. Add the room to the rooms checked, or check the slab it stands on.`);
  }
  return {
    status,
    floorArea: area(floorMm2),
    targetArea: area(targetMm2),
    reserve: area(reserveMm2),
    unprogrammedArea: area(unprogrammedMm2),
    rooms,
    roomsWithoutTarget,
    targetsWithoutRoom,
    reasons,
  };
}
