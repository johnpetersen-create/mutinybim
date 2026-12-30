// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { finish, refuse, type AuthoredWrite, type ExecuteResult } from "../command-core";
import { lengthText, unitSystemOf } from "../display-units";
import { ELEMENT_ID_MAX_LENGTH } from "../ids";
import { positionOnNewLevel } from "../levels";
import { TrackedReader, requireKind } from "../model";
import { draftElements } from "../store";
import { asElementId, type BimElement, type ElementId, type ModelState } from "../types";
import { linksOf } from "./geometry";
import { floorForPiece, levelsByHeight, partitionOnFloor } from "./levels-across";
import type { RunFitting, RunPoint, RunSegment } from "./types";
import { runLabel } from "./validate";

/**
 * set_run_level: put existing runs on another level. The pieces keep their
 * ids, sizes, system, slope, fittings, branches and connections.
 *
 * - keep "elevation" (default): where they are in the building. Heights are
 *   measured from the new level instead, so nothing moves and nothing joined
 *   has to follow. A riser can have its upper pieces on a nearby level and its
 *   lower pieces on the old one.
 * - keep "offset": the same height above the new level as above the old one,
 *   so the pieces move up or down by the difference. Refused where a piece is
 *   joined to something that stays, because the joint would open.
 *
 * Taps, tees and valves sitting on a named piece go with it, and so does a
 * fitting whose every neighbour goes. Each piece is filed under the floor it
 * runs through, as `route_run` files it.
 */

const idSchema = z.string().min(1).max(ELEMENT_ID_MAX_LENGTH);

/** A piece may not be put further than this from its level, unless that brings it closer than it was. */
export const RUN_LEVEL_REACH_MM = 30_000;

export const setRunLevelSchema = z
  .object({
    type: z.literal("set_run_level"),
    /** Run segments and fittings, of any discipline. */
    ids: z.array(idSchema).min(1).max(500),
    levelId: idSchema,
    /** elevation (default): the same place in the building. offset: the same height above the new level. */
    keep: z.enum(["elevation", "offset"]).optional(),
  })
  .strict();
export type SetRunLevel = z.infer<typeof setRunLevelSchema>;

type Piece = RunSegment | RunFitting;
type Elements = Readonly<Record<string, BimElement>>;

const isPiece = (el: BimElement | undefined): el is Piece => el?.kind === "run_segment" || el?.kind === "run_fitting";
const heightsOf = (el: Piece): number[] => (el.kind === "run_segment" ? [el.start.z, el.end.z] : [el.position.z]);
const midOf = (zs: readonly number[]) => (Math.min(...zs) + Math.max(...zs)) / 2;

/** The named pieces, what sits on them, and the fittings between them. Ids that aren't run pieces are left out. */
export function collectRunLevelChange(elements: Elements, ids: readonly string[]): ElementId[] {
  const moving = new Set<ElementId>();
  for (const id of ids) {
    const el = elements[id];
    if (!isPiece(el)) continue;
    moving.add(el.id);
    if (el.kind === "run_segment") for (const b of el.branches) moving.add(b);
  }
  for (const id of [...moving]) {
    const el = elements[id];
    if (!isPiece(el)) continue;
    for (const [, link] of linksOf(el)) {
      const f = elements[link.elementId];
      if (f?.kind === "run_fitting" && !f.host && linksOf(f).every(([, l]) => moving.has(l.elementId))) moving.add(f.id);
    }
  }
  return [...moving];
}

/** The piece with every stored height shifted by `by`. */
function shifted(el: Piece, by: number): Piece {
  const up = (p: RunPoint): RunPoint => ({ ...p, z: Math.round((p.z + by) * 1000) / 1000 });
  if (el.kind === "run_fitting") return { ...el, position: up(el.position), ports: el.ports.map((p) => ({ ...p, position: up(p.position) })) };
  return {
    ...el,
    start: up(el.start),
    end: up(el.end),
    ...(el.flex ? { flex: { ...el.flex, path: el.flex.path.map(up) } } : {}),
  };
}

export function setRunLevel(model: ModelState, command: SetRunLevel): ExecuteResult {
  const reader = new TrackedReader(model);
  const level = requireKind(reader.get(asElementId(command.levelId)), "level");
  const keep = command.keep ?? "elevation";
  const units = unitSystemOf(model);
  for (const raw of command.ids) {
    const el = reader.get(asElementId(raw));
    if (!isPiece(el)) refuse("wrong_kind", `${raw} isn't a run piece. Move equipment to another level with set_part_level`, [el.id]);
  }
  const collected = collectRunLevelChange(model.elements, command.ids);
  const moving = new Set(collected);
  const working = draftElements(model.elements);
  const levels = levelsByHeight(model);
  for (const l of levels) reader.get(l.id);
  const touched: ElementId[] = [];
  const authored: AuthoredWrite[] = [];

  for (const id of collected) {
    const el = reader.get(id);
    if (!isPiece(el)) continue;
    const name = `${runLabel(model.elements, el)} (${el.id})`;
    if (el.kind === "run_fitting" && el.host && !moving.has(el.host.segmentId)) {
      refuse("invalid_value", `${name} sits on ${el.host.segmentId} and stays on its level. Name that piece too`, [el.id, el.host.segmentId]);
    }
    if (el.levelId === level.id) continue;
    const from = requireKind(reader.get(el.levelId), "level");
    const { offsetMm: shift, dz } = positionOnNewLevel(from, level, 0, keep);
    if (dz !== 0) {
      const stays = linksOf(el).find(([, link]) => !moving.has(link.elementId));
      if (stays) {
        refuse(
          "anchored_would_move",
          `${name} would move ${lengthText(Math.abs(dz), units)} ${dz < 0 ? "down" : "up"} and come away from ${stays[1].elementId}. Keep its elevation (keep "elevation"), name everything it joins, or disconnect it first`,
          [el.id, stays[1].elementId],
        );
      }
    }
    const next = shifted(el, shift);
    const was = Math.min(...heightsOf(el).map(Math.abs));
    const now = Math.min(...heightsOf(next).map(Math.abs));
    if (now > RUN_LEVEL_REACH_MM && now > was) {
      refuse("invalid_value", `${name} would be ${lengthText(now, units)} from ${level.name}, further than from ${from.name}, where it is now. Choose a level within ${lengthText(RUN_LEVEL_REACH_MM, units)} of it`, [el.id, level.id]);
    }
    const floor = floorForPiece(levels, level, level.elevationMm + midOf(heightsOf(next)));
    working[el.id] = { ...next, levelId: level.id, ...(el.partition ? { partition: partitionOnFloor(el.partition, floor) } : {}) };
    touched.push(el.id);
    authored.push({ elementId: el.id, field: "levelId", value: level.id });
  }
  if (touched.length === 0) refuse("invalid_value", `Every piece named is already on ${level.name}`, command.ids.map(asElementId));
  const where = keep === "elevation" ? "at the same elevation" : `at the same height above it`;
  return finish(reader, working, touched, authored, () => authored.map((a) => ({ kind: "field_equals" as const, elementId: a.elementId, field: a.field, value: a.value })), {
    summary: [`Put ${touched.length} run piece${touched.length === 1 ? "" : "s"} on ${level.name}, ${where}`],
  });
}
