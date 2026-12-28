// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  asElementId, cross, draftElements, finish, guard, lengthText, refuse, sub, TrackedReader, unitSystemOf, wallFaceFrame,
  type ElementKindItem, type StoredAddOnElement, type Wall,
} from "@permitzip/bim-kernel";
import type { PackCommandDef } from "@permitzip/bim-pack/runtime";
import { decodeFeatureLineRecord, type FeatureLine } from "./feature-lines";
import { GRADING_SURFACE_KIND } from "./surfaces";

export const TERRAIN_WALL_CONTACT_KIND = "civil.terrain_wall_contact";
export const CREATE_TERRAIN_WALL_CONTACT = "civil.create_terrain_wall_contact";

/** Tolerance for snapping ends, separating two picks and keeping the marked stretch parallel to the wall. */
const SNAP_MM = 1;
/**
 * A design line belongs to the face it is drawn at. Whole-millimetre coordinates
 * on a skewed wall sit up to 0.7 mm off that face; a line set out from the wall
 * is a different line.
 */
export const GRADE_LINE_FACE_TOLERANCE_MM = 5;

const id = z.string().trim().min(1).max(200);
const planPoint = z.object({ xMm: z.number().finite(), yMm: z.number().finite() }).strict();
const contactFields = {
  id, wallId: id, wallSide: z.enum(["left", "right"]), terrainId: id,
  // Plan points in model coordinates. They stay put when the wall is edited.
  from: planPoint, to: planPoint,
  gradeLineId: id.optional(),
};
const recordSchema = z.object({ kind: z.literal(TERRAIN_WALL_CONTACT_KIND), ...contactFields });
const commandSchema = z.object({ type: z.literal(CREATE_TERRAIN_WALL_CONTACT), ...contactFields }).strict();

export type TerrainWallContact = Omit<z.output<typeof recordSchema>, "kind">;

declare module "@permitzip/bim-kernel/types" {
  interface AddOnElementTypes { "civil.terrain_wall_contact": StoredAddOnElement<z.output<typeof recordSchema>> }
}
type CreateTerrainWallContactCommand = z.output<typeof commandSchema>;
declare module "@permitzip/bim-kernel/commands" {
  interface PackCommandTypes { [CREATE_TERRAIN_WALL_CONTACT]: CreateTerrainWallContactCommand }
}

type PlanPoint = TerrainWallContact["from"];

export function readTerrainWallContact(record: object): TerrainWallContact | null {
  const result = recordSchema.safeParse(record);
  if (!result.success) return null;
  const { from, to } = result.data;
  return from.xMm !== to.xMm || from.yMm !== to.yMm ? result.data : null;
}

/** The marked stretch along the wall as it stands now: its face, and distances from the wall start. */
export interface TerrainWallStretch {
  readonly side: "left" | "right";
  readonly fromMm: number;
  readonly toMm: number;
}

function alongWall(wall: Pick<Wall, "start" | "end">): { length: number; station(point: PlanPoint): number } {
  const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y;
  const length = Math.hypot(dx, dy);
  return { length, station: point => ((point.xMm - wall.start.x) * dx + (point.yMm - wall.start.y) * dy) / length };
}

/**
 * Where the two marked plan points fall along the wall as it stands now.
 * The command saves them on the wall line, in the wall's direction, so the side is
 * the wall's left or right at that time. A wall since turned end for end keeps the
 * same physical face. Null when the points no longer line up with the wall or fall
 * beyond its ends.
 */
export function terrainWallStretch(
  wall: Pick<Wall, "start" | "end">, contact: Pick<TerrainWallContact, "wallSide" | "from" | "to">,
): TerrainWallStretch | null {
  const { length, station } = alongWall(wall);
  if (!(length > 0)) return null;
  const from = station(contact.from), to = station(contact.to);
  const first = Math.min(from, to), last = Math.max(from, to);
  const marked = { x: contact.to.xMm - contact.from.xMm, y: contact.to.yMm - contact.from.yMm };
  // A parallel move shifts both marks equally. A turn changes their separation across the wall.
  const acrossMm = cross(sub(wall.end, wall.start), marked) / length;
  if (Math.abs(acrossMm) > SNAP_MM || first < -SNAP_MM || last > length + SNAP_MM) return null;
  const fromMm = Math.max(0, first), toMm = Math.min(length, last);
  if (!(toMm > fromMm)) return null;
  const otherSide = contact.wallSide === "left" ? "right" : "left";
  return { side: to < from ? otherSide : contact.wallSide, fromMm, toMm };
}

/** Stations along the wall axis with model elevations on its selected face. */
export function terrainWallGradeProfile(line: FeatureLine, wall: Wall, stretch: TerrainWallStretch):
    readonly { stationMm: number; elevationMm: number }[] | null {
  // Offsets and daylight lines can store sampled terrain elevations as plain numbers.
  if (line.closed || line.vertices.length < 2 || line.parentFeatureLineId || line.targetSurfaceId) return null;
  const { position, normal, tangent } = wallFaceFrame(wall, 0, stretch.side === "left" ? 1 : -1);
  const profile: { stationMm: number; elevationMm: number }[] = [];
  for (const vertex of line.vertices) {
    if (vertex.elevationMm === undefined || vertex.relativeToSurfaceId !== undefined) return null;
    const dx = vertex.xMm - position.x;
    const dy = vertex.yMm - position.y;
    if (Math.abs(dx * normal.x + dy * normal.y) > GRADE_LINE_FACE_TOLERANCE_MM) return null;
    profile.push({ stationMm: dx * tangent.x + dy * tangent.y, elevationMm: vertex.elevationMm });
  }
  const head = profile[0], tail = profile.at(-1);
  if (!head || !tail) return null;
  const backwards = head.stationMm > tail.stationMm;
  if (backwards) profile.reverse();
  if (profile.some((p, i) => {
    const before = profile[i - 1];
    return before !== undefined && p.stationMm <= before.stationMm;
  })) return null;
  const [first, last] = backwards ? [tail, head] : [head, tail];
  if (first.stationMm > stretch.fromMm + GRADE_LINE_FACE_TOLERANCE_MM || last.stationMm < stretch.toMm - GRADE_LINE_FACE_TOLERANCE_MM) return null;
  first.stationMm = Math.min(first.stationMm, stretch.fromMm);
  last.stationMm = Math.max(last.stationMm, stretch.toMm);
  return profile;
}

export const TERRAIN_WALL_CONTACT_KIND_ROW: ElementKindItem = {
  kind: TERRAIN_WALL_CONTACT_KIND,
  label: "Terrain contact at a wall face",
  nature: "intent",
  upgrade: { newForOlderPeers: true },
  read: record => readTerrainWallContact(record)
    ? { ok: true }
    : { ok: false, reason: "A terrain contact needs a wall face, a terrain surface and two separate plan points along the wall." },
};

export const CREATE_TERRAIN_WALL_CONTACT_COMMAND: PackCommandDef = {
  type: CREATE_TERRAIN_WALL_CONTACT,
  schema: commandSchema,
  execute(model, command) {
    return guard(() => {
      const parsed = commandSchema.safeParse(command);
      if (!parsed.success) refuse("invalid_value", "Give a wall face, a terrain surface and the two plan points that end the stretch, in millimetres.");
      const { type: _type, ...given } = parsed.data;
      const reader = new TrackedReader(model);
      const contactId = asElementId(given.id);
      if (reader.find(contactId)) refuse("already_exists", `Element ${contactId} already exists. Choose another contact ID.`, [contactId]);
      const wall = reader.get(asElementId(given.wallId));
      if (wall.kind !== "wall") refuse("wrong_kind", "Choose a wall for this terrain contact.", [wall.id]);
      if (wall.placement?.kind === "path") refuse("unsupported_geometry", "Choose a straight wall for this terrain contact.", [wall.id]);
      const terrain = reader.get(asElementId(given.terrainId));
      if (String(terrain.kind) !== GRADING_SURFACE_KIND) refuse("wrong_kind", "Choose a civil grading surface for this wall.", [terrain.id]);

      // Save where the points fall on the wall line, first the one nearer the wall start.
      const { length, station } = alongWall(wall);
      const from = station(given.from), to = station(given.to);
      const first = Math.min(from, to), last = Math.max(from, to);
      const fromMm = Math.max(0, first), toMm = Math.min(length, last);
      if (!(length > 0 && wall.thickness > 0 && first >= -SNAP_MM && last <= length + SNAP_MM && toMm - fromMm >= SNAP_MM)) {
        const minimum = lengthText(SNAP_MM, unitSystemOf(model), { round: "up" });
        refuse("invalid_value", `Choose two points along the wall, at least ${minimum} apart.`, [wall.id]);
      }
      const onWall = (mm: number): PlanPoint => ({
        xMm: Math.round((wall.start.x + (wall.end.x - wall.start.x) * mm / length) * 1000) / 1000,
        yMm: Math.round((wall.start.y + (wall.end.y - wall.start.y) * mm / length) * 1000) / 1000,
      });
      const contact: TerrainWallContact = { ...given, from: onWall(fromMm), to: onWall(toMm) };
      if (contact.gradeLineId !== undefined) {
        const grade = reader.get(asElementId(contact.gradeLineId));
        const decoded = decodeFeatureLineRecord(grade);
        if (!decoded.ok || !terrainWallGradeProfile(decoded.featureLine, wall, { side: contact.wallSide, fromMm, toMm })) {
          const limit = lengthText(GRADE_LINE_FACE_TOLERANCE_MM, unitSystemOf(model), { round: "down" });
          refuse("invalid_value", `Choose an open design line with its own elevations, within ${limit} of the selected wall face and covering the whole marked stretch.`, [grade.id, wall.id]);
        }
      }

      const working = draftElements(model.elements);
      working[contactId] = {
        ...contact, kind: TERRAIN_WALL_CONTACT_KIND, id: contactId, version: 0, authoredRev: {},
        ...(wall.partition && { partition: wall.partition }),
      };
      return finish(reader, working, [contactId], [], () => [], {
        summary: [`Marked a stretch of the ${contact.wallSide} face of wall ${wall.id} for contact with terrain ${terrain.id}.`],
      });
    });
  },
};
