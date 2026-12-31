// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from "../canonical";
import type { Command, EditBatchCommand } from "../commands";
import { lockedRefusal } from "../elements/lock";
import { round, roundVec } from "../geometry";
import { MATERIAL_ID_KEY } from "../materials/contract";
import { lockRefusal } from "../organization/rules";
import { partDefinition } from "../parts";
import { elementsOfKind } from "../store";
import { elementLevel } from "../surfaces/faces";
import type { ModelState } from "../types";
import { assetEnvelopeWallElementId, assetPlaneElementId, planeCover } from "./asset-envelope";
import { compareGeneratedAssetBases, type GeneratedAssetBasis } from "./asset-basis";

export { assetEnvelopeWallElementId, assetPlaneElementId };

type EditStep = EditBatchCommand["commands"][number];
type CreateElement = Extract<Command, { type: "create_element" }>;
type Member = GeneratedAssetBasis["members"][number];
const partIdFor = (id: string) => `asset-candidate:${id}`;
const typeIdFor = (id: string) => `asset-candidate-type:${id}`;

function placement(member: Member, levelId: string, levelElevationMm: number) {
  const { a, b, section } = member;
  if (!section) throw new Error("Review the member section before placing a candidate body.");
  const vertical = member.runMm === 0;
  const dx = b.x - a.x, dy = b.y - a.y, rise = b.z - a.z;
  const run = vertical ? 0 : Math.hypot(dx, dy), length = Math.hypot(dx, dy, rise);
  const position = roundVec(a);
  const rawYaw = vertical ? 0 : Math.atan2(dy, dx) * 180 / Math.PI;
  // Match the native part command's stored orientation and insertion precision.
  const storedYaw = round(((rawYaw % 360) + 360) % 360, 6);
  const rotationDeg = storedYaw === 360 ? 0 : storedYaw;
  const rad = rotationDeg * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
  const offsetMm = round(a.z - levelElevationMm);
  const ox = a.x - position.x, oy = a.y - position.y;
  // Include the insertion residual before the builder quantizes the body to 0.001 mm.
  const u = c * ox + s * oy, across = -s * ox + c * oy, v = a.z - (levelElevationMm + offsetMm);
  const width = section.widthMm / 2, depth = section.depthMm / 2;

  // A side profile uses local X/Z. Horizontal/inclined sections use width along
  // local Y and depth normal to the axis in X/Z. Plumb sections instead use
  // width along local X and depth along local Y, matching the candidate frame.
  const deepU = -rise / length * depth, deepV = run / length * depth;
  const profile: ReadonlyArray<readonly [number, number]> = vertical ? [
    [-width, Math.min(0, rise)], [width, Math.min(0, rise)], [width, Math.max(0, rise)], [-width, Math.max(0, rise)],
  ] : [
    [-deepU, -deepV], [run - deepU, rise - deepV], [run + deepU, rise + deepV], [deepU, deepV],
  ];
  const halfExtrusion = vertical ? depth : width;
  // Preserve the original saved candidate's fixed side sketch, including IDs and
  // winding. Its drawing plane has normal -Y, so the extrusion limits reverse.
  const points = profile.map(([x, z], i) => ({ id: `sk1p${i + 1}`, u: round(u + x), v: round(v + z) }));
  const entities = points.map(({ id: a }, i) => ({ kind: "line" as const, id: `sk1e${i + 1}`, a, b: `sk1p${(i + 1) % points.length + 1}` }));
  const label = "Extrude (side) profile";
  const definition = partDefinition("Asset basis candidate", {
    typeName: member.label, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: [], symbol: [], tagFields: ["mark", "type_name"], source: { kind: "script" },
    model: {
      schema: 2, id: "asset_basis_candidate", referencePlanes: [], symbols: [], planDisplay: "model", types: [],
      sketches: [{ id: "sk1", name: label, plane: "center_fb", points, entities,
        constraints: points.map(({ id, u, v }) => ({ kind: "fix", point: id, u, v })) }],
      profiles: [{ id: "pr2", name: label, sketch: "sk1", outer: { edges: entities.map((e) => e.id) } }],
      features: [{ kind: "extrude", id: "candidate", name: "Extrude (side)", operation: "join", profile: "pr2",
        start: -round(across + halfExtrusion), end: -round(across - halfExtrusion) }],
    },
  });

  return { type: "place_part" as const, partId: partIdFor(member.id), typeId: typeIdFor(member.id), partType: definition,
    levelId, position, offsetMm, rotationDeg };
}

const placeable = (member: Member) => member.reference.state === "specified" && member.geometry !== null && member.section !== null;

/** Native datum commands. Keep the exact basis available rather than silently snapping reviewed values. */
export function assetDatumCommands(proof: GeneratedAssetBasis, levelId: string): CreateElement[] {
  for (const row of proof.grids) {
    for (const point of [row.a, row.b]) if ([point.x, point.y].some((n) => Math.abs(n - round(n)) > 1e-8)) {
      throw new Error("This native grid requires positions on the model's 0.001 mm placement grid. The exact design basis remains available for review.");
    }
  }
  return proof.grids.map((row): CreateElement => ({
    type: "create_element", elementId: row.id, levelId, kind: "grid",
    placement: { kind: "line", start: { x: row.a.x, y: row.a.y }, end: { x: row.b.x, y: row.b.y } }, label: row.label,
  }));
}

/** Fresh native placements. Callers preflight commands together with any datum lines before staging. */
export function planAssetMembers(model: ModelState, proof: GeneratedAssetBasis, levelId: string) {
  const candidates = proof.members.filter(placeable);
  const referenceOnly = proof.members.filter((member) => !placeable(member)).map(({ id }) => id);
  const level = model.elements[levelId];
  if (level?.kind !== "level") throw new Error("Choose one existing level for the candidate members.");
  const occupied = candidates.find(({ id }) => model.elements[partIdFor(id)] !== undefined || model.elements[typeIdFor(id)] !== undefined);
  if (occupied) throw new Error(`Candidate ${occupied.id} already has a placement or part type. This only creates fresh candidates.`);
  const bodies = candidates.map((member) => placement(member, levelId, level.elevationMm));
  return { bodies, referenceOnly };
}

type Envelope = NonNullable<GeneratedAssetBasis["envelopes"]>[number];
type CoverSpec = (cover: Extract<Envelope["body"], { kind: "cover" }>, levelElevationMm: number) => Pick<CreateElement, "kind" | "values">;

function envelopeCommands(envelope: Envelope, levelId: string, levelElevationMm: number, coverSpec: CoverSpec): CreateElement[] {
  const { body } = envelope;
  if (!body) return [];
  const area = (ring: readonly { x: number; y: number }[]) => ({ kind: "area" as const, outline: ring.map(({ x, y }) => ({ x, y })) });
  const size = { thicknessMm: round(body.thicknessMm) };
  if (body.kind === "floor") {
    return [{ type: "create_element", elementId: envelope.id, levelId, kind: "slab", label: envelope.label,
      placement: area(envelope.outlineMm), baseOffsetMm: round(body.topMm - levelElevationMm), size }];
  }
  if (body.kind === "planes") {
    // One native flat or shed roof per declared plane. Their shared edges meet at a ridge, hip or valley.
    return body.planes.map((plane): CreateElement => {
      const { kind, values } = coverSpec(planeCover(body, plane), levelElevationMm);
      return { type: "create_element", elementId: assetPlaneElementId(envelope.id, plane.id), levelId, kind,
        label: `${envelope.label} ${plane.id}`, placement: area(plane.outlineMm), size, values };
    });
  }
  const { kind, values } = coverSpec(body, levelElevationMm);
  return [{ type: "create_element", elementId: envelope.id, levelId, kind, label: envelope.label, placement: area(envelope.outlineMm), size, values }];
}

/**
 * Fresh native slabs and flat or shed roofs for the envelopes a basis can place, one roof per plane of a
 * multi-plane cover. Provisional envelopes, concave covers and stepped or notched planes stay reference only, with the reason. Callers preflight these with the datum lines.
 */
export function planAssetEnvelopes(model: ModelState, proof: GeneratedAssetBasis, levelId: string, coverSpec: CoverSpec) {
  const level = model.elements[levelId];
  if (level?.kind !== "level") throw new Error("Choose one existing level for the envelope candidates.");
  const rows = proof.envelopes ?? [];
  const commands = rows.flatMap((row) => envelopeCommands(row, levelId, level.elevationMm, coverSpec));
  const occupied = commands.find(({ elementId }) => model.elements[elementId] !== undefined);
  if (occupied) throw new Error(`Envelope ${occupied.elementId} is already in the model. This only creates fresh candidates.`);
  const referenceOnly = rows.flatMap(({ id, referenceOnly: why }) => why ? [{ id, reason: why.reason, detail: why.detail }] : []);
  return { commands, referenceOnly };
}

/**
 * Fresh native walls along the declared edges of envelope outlines. A wall whose top follows a cover
 * binds its top surface to that roof (or to the roof under it when spanning multiple planes of a gable),
 * so sloped and gabled tops stay tied to the cover. Provisional walls and walls referencing a
 * reference-only floor or cover stay reference only, with the reason.
 */
export function planAssetEnvelopeWalls(model: ModelState, proof: GeneratedAssetBasis, levelId: string) {
  const level = model.elements[levelId];
  if (level?.kind !== "level") throw new Error("Choose one existing level for the envelope wall candidates.");
  const rows = proof.envelopeWalls ?? [];
  const commands = rows.flatMap((wall): CreateElement[] => {
    const { body } = wall;
    if (!body) return [];
    const values = body.material ? { [MATERIAL_ID_KEY]: body.material } : undefined;
    return body.segments.map((seg): CreateElement => {
      const label = body.segments.length === 1 ? wall.label : `${wall.label} ${seg.edgeIndex + 1}`;
      const baseOffsetMm = round(seg.baseMm - level.elevationMm);
      return {
        type: "create_element",
        elementId: seg.elementId,
        levelId,
        kind: "wall",
        label,
        placement: { kind: "line", start: roundVec(seg.startMm), end: roundVec(seg.endMm) },
        ...(baseOffsetMm !== 0 ? { baseOffsetMm } : {}),
        ...(body.typeId ? { typeId: body.typeId } : {}),
        ...(values ? { values } : {}),
        ...(seg.coverBinding
          ? {
            size: { thicknessMm: round(body.thicknessMm) },
            topSurface: {
              to: "roof" as const,
              ...(seg.coverBinding.roofElementId ? { elementId: seg.coverBinding.roofElementId } : {}),
              ...(seg.coverBinding.offsetMm !== 0 ? { offsetMm: round(seg.coverBinding.offsetMm) } : {}),
            },
          }
          : { size: { thicknessMm: round(body.thicknessMm), heightMm: round(seg.maxHeightMm) } }),
      };
    });
  });
  const occupied = commands.find(({ elementId }) => model.elements[elementId] !== undefined);
  if (occupied) throw new Error(`Envelope wall ${occupied.elementId} is already in the model. This only creates fresh candidates.`);
  const referenceOnly = rows.flatMap(({ id, referenceOnly: why }) => why ? [{ id, reason: why.reason, detail: why.detail }] : []);
  return { commands, referenceOnly };
}

/**
 * Regenerate only the changed members of an already placed basis, in place and under their
 * stable IDs. Each changed member's part type is redefined and its part moved or turned to
 * the new insertion; every unchanged member and datum line gets no command at all.
 */
export function planAssetRegeneration(
  model: ModelState, before: GeneratedAssetBasis, after: GeneratedAssetBasis, levelId: string, hold: readonly string[] = [],
) {
  const diff = compareGeneratedAssetBases(before, after);
  const known = new Set([...diff.changed, ...diff.unchanged]);
  const locked = [...new Set(hold)];
  const unknown = locked.filter((id) => !known.has(id));
  if (unknown.length) throw new Error(`Lock only stable IDs from the preview. Not found: ${unknown.join(", ")}.`);
  const changed = new Set(diff.changed);
  const moved = locked.filter((id) => changed.has(id));
  if (moved.length) throw new Error(`The revision changes locked ${moved.join(", ")}. Unlock them or keep them as they were.`);
  const grids = new Set(after.grids.map(({ id }) => id));
  if (diff.frameChanged || diff.added.length || diff.removed.length || diff.changed.some((id) => grids.has(id))) {
    throw new Error("Regenerating in place covers changed members, zones and sections only. A changed frame, datum line or set of IDs needs a fresh placement.");
  }
  const envelopes = new Set((after.envelopes ?? []).map(({ id }) => id));
  const reshaped = diff.changed.filter((id) => envelopes.has(id));
  if (reshaped.length) throw new Error(`Regenerating in place does not update floors or covers. ${reshaped.join(", ")} changed; place the revision fresh instead.`);
  const envelopeWalls = new Set((after.envelopeWalls ?? []).map(({ id }) => id));
  const reshapedWalls = diff.changed.filter((id) => envelopeWalls.has(id));
  if (reshapedWalls.length) throw new Error(`Regenerating in place does not update envelope walls. ${reshapedWalls.join(", ")} changed; place the revision fresh instead.`);
  const old = new Map(before.members.map((member) => [member.id, member]));
  const must = <T>(value: T | undefined, id: string): T => {
    if (value === undefined) throw new Error(`Member ${id} is not in the previous basis. Place the whole revision as a fresh candidate instead.`);
    return value;
  };
  const redo = after.members.filter((member) => changed.has(member.id));
  const flipped = redo.find((member) => placeable(member) !== placeable(must(old.get(member.id), member.id)));
  if (flipped) throw new Error(`Member ${flipped.id} would change between a placed body and a reference line. Place the whole revision as a fresh candidate instead.`);
  const bodies = redo.filter(placeable);
  const regenerated = new Set<string>();
  const level = model.elements[levelId];
  if (level?.kind !== "level") throw new Error("Choose the level the earlier candidate was placed on.");
  const verifyOld = (member: Member) => {
    const expected = placement(member, levelId, level.elevationMm);
    const part = model.elements[expected.partId], type = model.elements[expected.typeId];
    if (part?.kind !== "part" || part.typeId !== expected.typeId || part.levelId !== levelId || type?.kind !== "part_type") {
      throw new Error(`Candidate ${member.id} is not placed on this level. Regenerate only a basis that was placed here before.`);
    }
    if (part.host || part.planeId || part.mount || part.positionId || part.planned || part.position.x !== expected.position.x ||
        part.position.y !== expected.position.y || part.offsetMm !== expected.offsetMm || part.rotationDeg !== expected.rotationDeg ||
        canonicalJson(type.definition) !== canonicalJson(expected.partType)) {
      throw new Error(`Candidate ${member.id} no longer matches the previous basis on this level. Keep the saved work and review the current candidate before regenerating.`);
    }
    return part;
  };
  const prior = new Map(before.members.filter(placeable).map((member) => [member.id, verifyOld(member)]));
  for (const row of before.grids) {
    const grid = model.elements[row.id];
    if (grid?.kind !== "grid" || elementLevel(model.elements, grid)?.id !== levelId || grid.label !== row.label ||
        grid.start.x !== row.a.x || grid.start.y !== row.a.y || grid.end.x !== row.b.x || grid.end.y !== row.b.y) {
      throw new Error(`Saved datum line ${row.id} no longer matches the previous basis. Review the current datum before regenerating.`);
    }
  }
  // Only a regenerated body can reach another instance. Use the model's part
  // index once for the batch and retain counts only for the candidate types.
  const partsByType = new Map(bodies.map((member) => [typeIdFor(member.id), 0]));
  if (partsByType.size > 0) {
    for (const part of elementsOfKind(model.elements, "part")) {
      const count = partsByType.get(part.typeId);
      if (count !== undefined) partsByType.set(part.typeId, count + 1);
    }
  }
  const staged = bodies.flatMap((member): EditStep[] => {
    const part = must(prior.get(member.id), member.id);
    const next = placement(member, levelId, level.elevationMm);
    const previous = placement(must(old.get(member.id), member.id), levelId, level.elevationMm);
    const out: EditStep[] = canonicalJson(next.partType) === canonicalJson(previous.partType) ? []
      : [{ type: "save_part_types", label: `Regenerate ${member.label}`, types: [{ typeId: next.typeId, definition: next.partType }] }];
    const turn = round(((next.rotationDeg - part.rotationDeg) % 360 + 540) % 360 - 180, 6);
    if (turn !== 0) out.push({ type: "rotate_elements", ids: [next.partId], angleDeg: turn });
    const dx = round(next.position.x - part.position.x), dy = round(next.position.y - part.position.y), dz = round(next.offsetMm - part.offsetMm);
    if (dx !== 0 || dy !== 0 || dz !== 0) out.push({ type: "move_elements", ids: [next.partId], delta: { x: dx, y: dy }, ...(dz !== 0 ? { dzMm: dz } : {}) });
    if (!out.length) return out;
    if (partsByType.get(part.typeId) !== 1) throw new Error(`The type for ${member.id} is shared by other instances. Regeneration would change more than the chosen body.`);
    const locked = lockedRefusal(part) ?? lockRefusal(model, {}, [part.id])?.message;
    if (locked) throw new Error(locked);
    if (Object.keys(part.links ?? {}).length || Object.keys(part.served ?? {}).length || part.feeds?.length) {
      throw new Error(`Candidate ${member.id} now has connections. Review the attached work separately before regenerating.`);
    }
    regenerated.add(next.partId);
    return out;
  });
  return {
    commands: staged, locked, changed: diff.changed,
    regenerated: [...regenerated],
    retained: after.members.filter((member) => !regenerated.has(partIdFor(member.id)) && placeable(member)).map(({ id }) => partIdFor(id)),
    referenceOnly: after.members.filter((member) => !placeable(member)).map(({ id }) => id),
  };
}
