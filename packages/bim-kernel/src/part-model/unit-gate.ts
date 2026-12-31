import { refuse, registerEditHook } from "../command-core";
import { decidingUndo, peerReads } from "../elements/feature";
import { round } from "../geometry";
import { BUILDING_FABRIC_DISCIPLINES } from "../registry/types";
import { TrackedReader } from "../model";
import { isUnitCodeOnly, PARAM_TEXT_DEFAULT_MAX, PARTS_LONG_TEXT_VALUES_FEATURE, PARTS_UNIT_CODES_FEATURE, type ParamDef } from "../parts";
import { carryConnectedRuns, RunPropagator } from "../routing/propagate";
import type { RunPoint } from "../routing/types";
import { carryLineJoins } from "../joins/solve";
import {
  isWallEndSide,
  lineHostTopMm,
  isStraightBeamHost,
  PARTS_BEAM_FOLLOW_XY_FEATURE,
  PARTS_LINE_HOST_FEATURE,
  PARTS_LINKED_WALL_FACE_FEATURE,
  PARTS_LINKED_WALL_FRONT_FEATURE,
  PARTS_PART_HOST_FEATURE,
  PARTS_POINT_COMPONENT_HOST_FEATURE,
  PARTS_WALL_END_HOST_FEATURE,
  isPartMount,
  mountCarrier,
  PARTS_WALL_FACE_HOST_FEATURE,
  partBaseMm,
  partOnPartFrame,
  partOnPartRef,
  partsHostedOnParts,
  partsHostedOnWalls,
  resolveMovedWallFacePart,
  wallFaceFrame,
} from "../spatial";
import type { BimElement, ElementId, ModelState, PartInstance } from "../types";

/**
 * Part writes gated on what peers read (units here; line hosts below).
 *
 * Part parameter units, expand then contract: every reader of this release
 * reads a unit code (`cfs`) as well as a v1 unit name (`gpm`); a part type
 * newly carrying a unit code is written only when the peers advertise
 * `parts:unit_codes`. A unit a type already carried passes, so a newer peer's
 * type round-trips; undo restores stored records and stands aside.
 */
function unitCodes(params: readonly ParamDef[]): Set<string> {
  const out = new Set<string>();
  for (const p of params) if (isUnitCodeOnly(p.unit)) out.add(`${p.name}:${p.unit ?? ""}`);
  return out;
}

function checkUnits(base: Readonly<Record<string, BimElement>>, working: Readonly<Record<string, BimElement>>, touchedIds: readonly ElementId[]): void {
  if (decidingUndo()) return;
  for (const id of touchedIds) {
    const next = working[id];
    if (next?.kind !== "part_type") continue;
    const now = unitCodes([...next.definition.typeParams, ...next.definition.instanceParams]);
    if (now.size === 0) continue;
    const prior = base[id];
    const before = prior?.kind === "part_type" ? unitCodes([...prior.definition.typeParams, ...prior.definition.instanceParams]) : new Set<string>();
    const added = [...now].find((u) => !before.has(u));
    if (added === undefined || peerReads(PARTS_UNIT_CODES_FEATURE)) continue;
    const [name, unit] = added.split(":");
    refuse("invalid_value", `${next.definition.familyName} ${next.definition.typeName}'s ${name} in ${unit} can't be saved yet: the model server this model is open on is an older version that reads only the original part unit names. Try again once the server is updated`, [next.id]);
  }
}

/** A plan attachment must not pull building fabric along with a device. */
function canFollowBeam(part: PartInstance): boolean {
  const discipline = part.partition?.discipline;
  return !!discipline && !BUILDING_FABRIC_DISCIPLINES.some(id => id === discipline);
}

/**
 * A part standing on a line-placed element (a unit on a beam): the element
 * must exist and have a line, and the host is written only when the peers
 * advertise `parts:line_host`. A host a part already had passes.
 */
function checkLineHosts(base: ModelState, working: Readonly<Record<string, BimElement>>, touchedIds: readonly ElementId[]): void {
  if (decidingUndo()) return;
  for (const id of touchedIds) {
    const next = working[id];
    if (next?.kind !== "part") continue;
    const prior = base.elements[id];
    const was = prior?.kind === "part" ? prior.host : undefined;
    const readsMount = (was?.kind === "element" && was.followXY !== undefined) || (next.host?.kind === "element" && next.host.followXY !== undefined);
    if (readsMount && !peerReads(PARTS_BEAM_FOLLOW_XY_FEATURE)) {
      refuse("invalid_value", "Following a beam in plan requires an updated server and clients.", [id]);
    }
    if (next.host?.kind !== "element") continue;
    if (next.host.followXY && !canFollowBeam(next)) {
      refuse("invalid_value", "A building fabric part cannot follow a beam. Turn off followXY.", [id]);
    }
    if (was?.kind === "element" && was.elementId === next.host.elementId && was.stationMm === next.host.stationMm && was.followXY === next.host.followXY) continue;
    if (next.host.followXY && !isStraightBeamHost(working[next.host.elementId])) {
      refuse("invalid_value", "A part can follow only a straight beam in plan. Choose a straight beam or turn off followXY.", [id]);
    }
    const name = next.mark || "The part";
    if (lineHostTopMm({ ...base, elements: working }, next.host.elementId, next.host.stationMm) === null) refuse("element_not_found", `${name} can't stand on ${next.host.elementId}: it isn't a beam, wall, grid or component with a line in this model`, [id]);
    if (!peerReads(PARTS_LINE_HOST_FEATURE)) refuse("invalid_value", `${name} can't be saved standing on a beam yet: the model server this model is open on is an older version that stores only slab and roof hosts. Try again once the server is updated`, [id]);
  }
}

/**
 * A part mounted on a wall's finish face: the host wall must exist, and the
 * host is written only when peers advertise `parts:wall_face_host`.
 */
function checkWallFaceHosts(base: ModelState, working: Readonly<Record<string, BimElement>>, touchedIds: readonly ElementId[]): void {
  if (decidingUndo()) return;
  for (const id of touchedIds) {
    const next = working[id];
    if (next?.kind === "part" && next.host?.kind === "linked_wall_face") {
      const prior = base.elements[id];
      if (prior?.kind === "part" && prior.host === next.host) continue;
      const { start, end } = next.host;
      if (Math.hypot(end.x - start.x, end.y - start.y) < 0.001) refuse("invalid_value", "A linked wall face needs a nonzero length", [id]);
      if (next.host.frontAxis !== undefined && !peerReads(PARTS_LINKED_WALL_FRONT_FEATURE)) {
        refuse("invalid_value", "Update the model server and connected editors to save the front axis of a part on a linked wall", [id]);
      }
      if (!peerReads(PARTS_LINKED_WALL_FACE_FEATURE)) refuse("invalid_value", "Update the model server to mount parts on linked wall faces", [id]);
      continue;
    }
    if (next?.kind !== "part" || next.host?.kind !== "wall_face") continue;
    const prior = base.elements[id];
    const was = prior?.kind === "part" ? prior.host : undefined;
    if (
      was?.kind === "wall_face" &&
      was.elementId === next.host.elementId &&
      was.stationMm === next.host.stationMm &&
      was.side === next.host.side &&
      (was.faceOffsetMm ?? 0) === (next.host.faceOffsetMm ?? 0)
    ) {
      continue;
    }
    const name = next.mark || "The part";
    if (working[next.host.elementId]?.kind !== "wall") {
      refuse("element_not_found", `${name} can't mount on ${next.host.elementId}: it isn't a wall in this model`, [id]);
    }
    if (!peerReads(PARTS_WALL_FACE_HOST_FEATURE)) {
      refuse("invalid_value", `${name} can't be saved mounted to a wall face yet: the model server this model is open on is an older version. Try again once the server is updated`, [id]);
    }
    if ((isWallEndSide(next.host.side) || next.host.stationMm < 0) && !peerReads(PARTS_WALL_END_HOST_FEATURE)) {
      refuse("invalid_value", `${name} can't be saved mounted on a wall end or before a wall's start yet: the model server this model is open on is an older version. Try again once the server is updated`, [id]);
    }
  }
}

/**
 * Parts mounted on a wall face:
 * 1. When a host wall moves, rotates, stretches or changes thickness, every
 *    hosted part follows its finish face inside the same atomic edit / undo step.
 * 2. When a hosted part itself is moved (e.g. dragged on a plan while its host
 *    wall stayed put), it slides smoothly along the nearest wall finish face
 *    within 450 mm (even hopping corners onto perpendicular walls), or detaches
 *    if dragged into open space away from walls.
 */
function followWallFaceHosts(base: ModelState, working: Record<string, BimElement>, touchedIds: ElementId[]): void {
  if (decidingUndo()) return;
  const changedWalls = new Set<string>();
  for (const id of touchedIds) {
    const next = working[id];
    if (next?.kind !== "wall") continue;
    const prev = base.elements[id];
    if (
      prev?.kind !== "wall" ||
      prev.start.x !== next.start.x ||
      prev.start.y !== next.start.y ||
      prev.end.x !== next.end.x ||
      prev.end.y !== next.end.y ||
      prev.thickness !== next.thickness
    ) {
      changedWalls.add(id);
    }
  }
  const alreadyTouched = new Set<string>(touchedIds);
  const hookTouched = new Set<ElementId>(touchedIds);
  let propagator: RunPropagator | null = null;
  const runPropagator = (): RunPropagator => {
    if (!propagator) propagator = new RunPropagator(new TrackedReader(base), working, hookTouched, alreadyTouched);
    return propagator;
  };
  const flushHookTouched = (): void => {
    for (const id of hookTouched) {
      if (!alreadyTouched.has(id)) {
        touchedIds.push(id);
        alreadyTouched.add(id);
      }
    }
  };
  // 1) Hosted parts whose host wall changed follow their wall's new finish face (O(|hosted parts on changed walls|), no full-model scan).
  if (changedWalls.size > 0) {
    const followers = partsHostedOnWalls(base.elements, working, changedWalls, touchedIds);
    // Record all following parts as moving so runs bridging two parts on the same moved wall don't refuse each other.
    const movingFollowers = new Set<string>(alreadyTouched);
    for (const part of followers) movingFollowers.add(part.id);
    let wallRuns: RunPropagator | null = null;
    let carriedJoins = false;
    for (const part of followers) {
      if (part.host?.kind !== "wall_face") continue;
      const wall = working[part.host.elementId];
      if (wall?.kind !== "wall") continue;
      if (!carriedJoins && !isWallEndSide(part.host.side) && (part.host.stationMm < 0 || part.host.stationMm > Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y))) {
        carryLineJoins(base.elements, working, touchedIds);
        carriedJoins = true;
      }
      const frame = wallFaceFrame(wall, part.host.stationMm, part.host.side, part.host.faceOffsetMm ?? 0, working);
      if (part.position.x === frame.position.x && part.position.y === frame.position.y && part.rotationDeg === frame.rotationDeg) continue;
      const hasLinks = Boolean(part.links && Object.keys(part.links).length > 0);
      if (hasLinks) {
        if (frame.rotationDeg !== part.rotationDeg) {
          refuse(
            "anchored_would_move",
            `${part.mark || part.id} has runs connected to it; disconnect them before turning its host wall`,
            [part.id, wall.id],
          );
        }
        const dx = round(frame.position.x - part.position.x);
        const dy = round(frame.position.y - part.position.y);
        if (dx !== 0 || dy !== 0) {
          if (!wallRuns) wallRuns = new RunPropagator(new TrackedReader(base), working, hookTouched, movingFollowers);
          carryConnectedRuns(wallRuns, part, { x: dx, y: dy, z: 0 });
        }
      }
      working[part.id] = { ...part, position: frame.position, rotationDeg: frame.rotationDeg };
      hookTouched.add(part.id);
    }
    flushHookTouched();
  }
  // 2) Fallback for any non-move_elements command that moved a wall-hosted or wall-mountable part
  //    without already updating its host record: snap via the spatial wall grid and carry connected runs.
  const workingModel: ModelState = { ...base, elements: working };
  const wallFaceAllowed = peerReads(PARTS_WALL_FACE_HOST_FEATURE);
  const wallEndAllowed = peerReads(PARTS_WALL_END_HOST_FEATURE);
  const initialCount = touchedIds.length;
  for (let i = 0; i < initialCount; i++) {
    const id = touchedIds[i];
    if (id === undefined) continue;
    const next = working[id];
    if (next?.kind !== "part" || next.planned !== undefined) continue;
    const prev = base.elements[id];
    if (prev?.kind !== "part") continue;
    const movedPos = prev.position.x !== next.position.x || prev.position.y !== next.position.y;
    if (!movedPos) continue;
    if (next.host?.kind === "linked_wall_face") {
      if (next.host !== prev.host) continue;
    } else if (next.host?.kind === "wall_face") {
      if (changedWalls.has(next.host.elementId)) continue;
      if (prev.host?.kind !== "wall_face") continue;
      const sameHost =
        prev.host.elementId === next.host.elementId &&
        prev.host.stationMm === next.host.stationMm &&
        prev.host.side === next.host.side &&
        (prev.host.faceOffsetMm ?? 0) === (next.host.faceOffsetMm ?? 0);
      if (!sameHost) continue;
    } else if (!(wallFaceAllowed && next.host === undefined && prev.host === undefined)) {
      continue;
    }
    const snapped = resolveMovedWallFacePart(workingModel, next, next.position, {
      wallFaceAllowed,
      wallEndAllowed,
      baseElements: base.elements,
      overlayWallIds: changedWalls,
      overlayChangedIds: touchedIds,
    });
    if (snapped.refusal) refuse("outside_host", snapped.refusal, [next.id]);
    if (!snapped.changed) continue;
    const dx = round(snapped.position.x - next.position.x);
    const dy = round(snapped.position.y - next.position.y);
    if ((dx !== 0 || dy !== 0) && next.links && Object.keys(next.links).length > 0) {
      carryConnectedRuns(runPropagator(), next, { x: dx, y: dy, z: 0 });
    }
    const { host: _prevHost, ...partBase } = next;
    const updated: PartInstance = {
      ...partBase,
      position: snapped.position,
      rotationDeg: snapped.rotationDeg,
      ...(snapped.host !== undefined ? { host: snapped.host } : {}),
    };
    working[id] = updated;
  }
  flushHookTouched();
}

/**
 * Long text part parameters (>400 chars, or `maxLength > 400` in a part type
 * definition): newly introduced values or definitions are written only when
 * peers advertise `parts:long_text_values`. Values already stored on the
 * element round-trip untouched; undo restores stored records and stands aside.
 */
function checkLongText(base: Readonly<Record<string, BimElement>>, working: Readonly<Record<string, BimElement>>, touchedIds: readonly ElementId[]): void {
  if (decidingUndo() || peerReads(PARTS_LONG_TEXT_VALUES_FEATURE)) return;
  for (const id of touchedIds) {
    const next = working[id];
    const prior = base[id];
    if (next?.kind === "part_type") {
      const priorParams = new Map<string, ParamDef>();
      if (prior?.kind === "part_type") {
        for (const p of [...prior.definition.typeParams, ...prior.definition.instanceParams]) priorParams.set(p.name, p);
      }
      for (const p of [...next.definition.typeParams, ...next.definition.instanceParams]) {
        const prev = priorParams.get(p.name);
        const addedLongLimit = p.maxLength !== undefined && p.maxLength > PARAM_TEXT_DEFAULT_MAX && !(prev?.maxLength !== undefined && prev.maxLength > PARAM_TEXT_DEFAULT_MAX);
        const addedLongDefault = typeof p.default === "string" && p.default.length > PARAM_TEXT_DEFAULT_MAX && prev?.default !== p.default;
        if (addedLongLimit || addedLongDefault) {
          refuse(
            "invalid_value",
            `${next.definition.familyName} ${next.definition.typeName}'s ${p.name} can't store text longer than ${PARAM_TEXT_DEFAULT_MAX} characters yet: the model server this model is open on is an older version. Try again once the server is updated`,
            [next.id],
          );
        }
      }
      const prevVals = prior?.kind === "part_type" ? prior.definition.typeValues : undefined;
      for (const [k, v] of Object.entries(next.definition.typeValues ?? {})) {
        if (typeof v === "string" && v.length > PARAM_TEXT_DEFAULT_MAX && prevVals?.[k] !== v) {
          refuse(
            "invalid_value",
            `${next.definition.familyName} ${next.definition.typeName}'s ${k} can't store text values longer than ${PARAM_TEXT_DEFAULT_MAX} characters yet: the model server this model is open on is an older version. Try again once the server is updated`,
            [next.id],
          );
        }
      }
      continue;
    }
    if (next?.kind === "part") {
      const prevVals = prior?.kind === "part" ? prior.values : undefined;
      for (const [k, v] of Object.entries(next.values ?? {})) {
        if (typeof v === "string" && v.length > PARAM_TEXT_DEFAULT_MAX && prevVals?.[k] !== v) {
          const name = next.mark || "The part";
          refuse(
            "invalid_value",
            `${name}'s ${k} can't store text values longer than ${PARAM_TEXT_DEFAULT_MAX} characters yet: the model server this model is open on is an older version. Try again once the server is updated`,
            [next.id],
          );
        }
      }
    }
  }
}

/**
 * A part mounted on another part: the host must be a placed part, not the
 * part itself and not itself mounted on a part (one level of mounting), and
 * a new mount requires the matching part or point component protocol feature.
 */
function checkPartHosts(base: ModelState, working: Readonly<Record<string, BimElement>>, touchedIds: readonly ElementId[]): void {
  if (decidingUndo()) return;
  for (const id of touchedIds) {
    const next = working[id];
    if (next?.kind !== "part" || !isPartMount(next.host)) continue;
    const name = next.mark || "The part";
    // The mount height already locates the base. A curb can survive a change of host or an earlier placement.
    if ((next.curbMm ?? 0) !== 0) refuse("invalid_value", `${name} can't use a curb on a part or point component. Set curbMm to 0 and use heightMm for the mounting height.`, [id]);
    if (next.host.kind === "point_component" && !peerReads(PARTS_POINT_COMPONENT_HOST_FEATURE)) refuse("invalid_value", "Mounting on point components requires an updated server and clients.", [id]);
    const carrier = mountCarrier(working[next.host.elementId], next.host.kind);
    const prior = base.elements[id];
    // Deleting the carrier keeps the reference for repair or undo. A mark,
    // service or other metadata edit must not try to mount the guest again.
    if (!carrier && prior?.kind === "part" && isPartMount(prior.host) && prior.host.kind === next.host.kind &&
        prior.host.elementId === next.host.elementId && prior.host.heightMm === next.host.heightMm &&
        prior.host.at.x === next.host.at.x && prior.host.at.y === next.host.at.y && prior.host.turnDeg === next.host.turnDeg &&
        prior.position.x === next.position.x && prior.position.y === next.position.y && prior.levelId === next.levelId &&
        prior.rotationDeg === next.rotationDeg && prior.offsetMm === next.offsetMm) continue;
    if (!carrier) refuse("element_not_found", `${name} can't mount on ${next.host.elementId}: it isn't a placed part in this model`, [id]);
    if (carrier.id === next.id) refuse("invalid_value", `${name} can't be mounted on itself`, [id]);
    if (isPartMount(carrier.host)) refuse("invalid_value", `${name} can't mount on ${carrier.mark || carrier.id}: that part is itself mounted on ${carrier.host.elementId}. Mount it on ${carrier.host.elementId} instead`, [id, carrier.id]);
    if (prior?.kind === "part" && isPartMount(prior.host) && prior.host.kind === next.host.kind && prior.host.elementId === next.host.elementId) continue;
    // Check both directions. An existing carrier cannot itself become a guest.
    const child = partsHostedOnParts(base.elements, working, new Set([id]), touchedIds)[0];
    if (child) refuse("invalid_value", `${name} already carries ${child.mark || child.id}. Detach it before mounting ${name} on another part`, [id, child.id]);
    if (next.host.kind === "part" && !peerReads(PARTS_PART_HOST_FEATURE)) refuse("invalid_value", `${name} can't be saved mounted on another part yet: the model server this model is open on is an older version. Try again once the server is updated`, [id]);
  }
}

/**
 * When a carrier moves, turns, rises or changes
 * level, every part on it follows in the same edit (its runs carried along);
 * when a mounted part is moved on its own, it stays mounted where it now is.
 */
function followPartHosts(base: ModelState, working: Record<string, BimElement>, touchedIds: ElementId[]): void {
  if (decidingUndo()) return;
  const model: ModelState = { ...base, elements: working };
  const moved = new Set<string>();
  for (const id of touchedIds) {
    const kind = working[id]?.kind === "component" ? "point_component" : "part";
    const next = mountCarrier(working[id], kind);
    if (!next) continue;
    const prev = mountCarrier(base.elements[id], kind);
    if (!prev || prev.position.x !== next.position.x || prev.position.y !== next.position.y || prev.rotationDeg !== next.rotationDeg || prev.levelId !== next.levelId || partBaseMm(base, prev) !== partBaseMm(model, next)) moved.add(id);
  }
  if (moved.size === 0) return;
  const alreadyTouched = new Set<string>(touchedIds);
  const hookTouched = new Set<ElementId>(touchedIds);
  const linked = new Map<ElementId, { guest: PartInstance; delta: RunPoint }>();
  for (const id of moved) {
    const guest = working[id];
    if (guest?.kind !== "part" || !isPartMount(guest.host) || moved.has(guest.host.elementId)) continue;
    // Moved on its own: it stays on its host, mounted where it now is.
    const carrier = mountCarrier(working[guest.host.elementId], guest.host.kind);
    if (carrier) working[guest.id] = { ...guest, host: { ...partOnPartRef(model, carrier, guest), kind: guest.host.kind } };
  }
  const followers = partsHostedOnParts(base.elements, working, moved, touchedIds);
  const moving = new Set([...alreadyTouched, ...followers.map((guest) => guest.id)]);
  for (const guest of followers) {
    if (!isPartMount(guest.host)) continue;
    const carrier = mountCarrier(working[guest.host.elementId], guest.host.kind);
    if (!carrier) continue;
    if (guest.host.kind === "point_component" && !peerReads(PARTS_POINT_COMPONENT_HOST_FEATURE)) refuse("invalid_value", "Moving a mounted point component requires an updated server and clients.", [guest.id]);
    // A guest translated together with the beam can already be in its final
    // position. Check its eligibility before skipping that second move.
    if (carrier.host?.kind === "element" && carrier.host.followXY && !canFollowBeam(guest)) {
      refuse("anchored_would_move", `Detach ${guest.mark || guest.id} before moving its beam-mounted host. A building fabric part cannot follow the move.`, [guest.id, carrier.id]);
    }
    const frame = partOnPartFrame(model, carrier, guest.host, guest.levelId);
    if (guest.position.x === frame.position.x && guest.position.y === frame.position.y && guest.rotationDeg === frame.rotationDeg && guest.offsetMm === frame.offsetMm) continue;
    if (guest.links && Object.keys(guest.links).length > 0) {
      if (frame.rotationDeg !== guest.rotationDeg) refuse("anchored_would_move", `${guest.mark || guest.id} has runs connected to it; disconnect them before turning ${carrier.mark || carrier.id}, the part it is mounted on`, [guest.id, carrier.id]);
      const delta = { x: round(frame.position.x - guest.position.x), y: round(frame.position.y - guest.position.y), z: round(frame.offsetMm - guest.offsetMm) };
      linked.set(guest.id, { guest, delta });
    }
    working[guest.id] = { ...guest, position: frame.position, rotationDeg: frame.rotationDeg, offsetMm: frame.offsetMm };
    hookTouched.add(guest.id);
  }
  if (linked.size > 0) {
    // Two guests translating together carry their connecting segment whole. Pushing one
    // end first would stretch it and make the other end look like a conflicting move.
    const bridges = new Map<ElementId, RunPoint>();
    for (const { guest, delta } of linked.values()) {
      for (const link of Object.values(guest.links ?? {})) {
        const seg = working[link.elementId];
        if (seg?.kind !== "run_segment" || seg.links.start?.elementId !== guest.id || !seg.links.end) continue;
        const other = linked.get(seg.links.end.elementId)?.delta;
        if (!other || other.x !== delta.x || other.y !== delta.y || other.z !== delta.z) continue;
        bridges.set(seg.id, delta);
        moving.add(seg.id);
      }
    }
    const runs = new RunPropagator(new TrackedReader(base), working, hookTouched, moving);
    for (const [id, delta] of bridges) runs.moveWhole(id, delta);
    for (const [id, delta] of bridges) runs.pushOutOf(id, delta);
    for (const { guest, delta } of linked.values()) carryConnectedRuns(runs, guest, delta);
  }
  for (const id of hookTouched) if (!alreadyTouched.has(id)) touchedIds.push(id);
}

registerEditHook("part-unit-codes", (base, working, touchedIds) => {
  checkUnits(base.elements, working, touchedIds);
  checkLongText(base.elements, working, touchedIds);
  checkLineHosts(base, working, touchedIds);
  checkWallFaceHosts(base, working, touchedIds);
  followWallFaceHosts(base, working, touchedIds);
  checkPartHosts(base, working, touchedIds);
  followPartHosts(base, working, touchedIds);
});
