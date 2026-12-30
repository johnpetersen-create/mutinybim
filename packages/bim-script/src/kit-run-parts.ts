// SPDX-License-Identifier: Apache-2.0
import { builtinPartTypes, insertPartOnRun, len3, lengthText, paramValue, segmentAxis, sizeLabel, sub3, supportAnchorPoints, drawnWidth, unitSystemOf, type ModelState, type PartInstance, type PartTypeDefinition, type RunSegment } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlacedPart } from "./kit-building";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { partTypeRef } from "./part-type-ref";
import { onCompleteWorking, onWorking } from "./working";

/** Parts that go on a run already drawn: hangers with their rods, and conduit boxes. */

/** Where along a straight run, from either end. Leave out both for its middle. */
export interface RunStation {
  readonly at?: Measure;
  readonly fromEnd?: Measure;
}

export interface PlaceHangerSpec extends RunStation {
  /** The straight run it carries. */
  readonly segment: string;
  /** A hanger type with a `rod_length`. Absent: the library clevis that fits a pipe this size. A trapeze or strut is named. */
  readonly type?: string;
  /** How long its rods are, or `"to_structure"`: up to the slab, deck or beam above (needs `reads: { all: true }`). */
  readonly rods: Measure | "to_structure";
  readonly mark?: string;
  readonly id?: string;
}

export interface PlacedHanger {
  readonly id: string;
  readonly typeId: string;
  readonly rodLengthMm: number;
}

export interface SetRodLengthSpec {
  /** Placed hangers, by id. */
  readonly hangers: string | readonly string[];
  readonly rods: Measure | "to_structure";
}

export interface PlaceConduitBoxSpec extends RunStation {
  /** The straight conduit it goes on: the run ends at one hub and carries on from the opposite one. */
  readonly segment: string;
  /** Absent: a junction box up to 1 in. conduit, a pull box above. */
  readonly kind?: "pull" | "junction";
  /** A box type of your own instead of the library's. */
  readonly type?: string;
  readonly mark?: string;
  readonly id?: string;
}

export interface PlacedConduitBox {
  readonly id: string;
  readonly typeId: string;
  /** The conduit before the box, and the piece that carries on after it. */
  readonly before: string;
  readonly after: string;
  /** A hub by its letter (`"c"`), to start another run at. */
  connector(hub: string): ReturnType<PlacedPart["connector"]>;
}

const HANGER_KEYS = knownOptionKeys<PlaceHangerSpec>({ segment: true, at: true, fromEnd: true, type: true, rods: true, mark: true, id: true });
const ROD_KEYS = knownOptionKeys<SetRodLengthSpec>({ hangers: true, rods: true });
const BOX_KEYS = knownOptionKeys<PlaceConduitBoxSpec>({ segment: true, at: true, fromEnd: true, kind: true, type: true, mark: true, id: true });
const ROD_LENGTH = "rod_length";
const ROD_BASE = "rod_base";

function straightRun(model: ModelState, id: string, what: string): RunSegment {
  const seg = model.elements[id];
  if (seg?.kind !== "run_segment") throw new ScriptRunError(`${what}: "${id}" is not a straight run in the model.`);
  return seg;
}

function stationOf(model: ModelState, seg: RunSegment, spec: RunStation, what: string): number {
  if (spec.at !== undefined && spec.fromEnd !== undefined) throw new ScriptRunError(`${what} takes \`at\` or \`fromEnd\`, not both.`);
  const total = len3(sub3(seg.end, seg.start));
  const at = spec.at !== undefined ? measureIn(spec.at, "mm") : spec.fromEnd !== undefined ? total - measureIn(spec.fromEnd, "mm") : total / 2;
  if (!(at > 0 && at < total)) throw new ScriptRunError(`${what}: that point isn't on ${seg.id}, which is ${lengthText(total, unitSystemOf(model))} long.`);
  return at;
}

const numberOf = (definition: PartTypeDefinition, name: string, own: PartInstance["values"] = {}): number | null => {
  const v = paramValue(definition, own, name);
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};

/** The rod length's own limits on this type, or why the type takes none. */
function rodParam(definition: PartTypeDefinition, what: string) {
  const param = definition.instanceParams.find((p) => p.name === ROD_LENGTH);
  if (!param) throw new ScriptRunError(`${what}: ${definition.familyName} ${definition.typeName} has no adjustable rods (an instance parameter named ${ROD_LENGTH}). Use a library hanger (builtin:hanger-…) or add one to the type.`);
  return param;
}

function checkRod(model: ModelState, definition: PartTypeDefinition, lengthMm: number, what: string): number {
  const { min, max } = rodParam(definition, what);
  const text = (mm: number) => lengthText(mm, unitSystemOf(model));
  if (!(lengthMm > 0)) throw new ScriptRunError(`${what}: a rod's length must be more than zero.`);
  if (typeof min === "number" && lengthMm < min) throw new ScriptRunError(`${what}: ${text(lengthMm)} is shorter than the ${text(min)} this hanger's rods can be.`);
  if (typeof max === "number" && lengthMm > max) throw new ScriptRunError(`${what}: ${text(lengthMm)} is longer than the ${text(max)} this hanger's rods can be. Hang it from something nearer.`);
  return lengthMm;
}

/** The rod length that ends at the structure above. Every rod of a hanger shares one length, so its holes must be level. */
function lengthToStructure(model: ModelState, part: PartInstance, definition: PartTypeDefinition, what: string): number {
  const name = part.mark || part.id;
  const set = supportAnchorPoints(model, { supportIds: [part.id] });
  const missing = set.unhosted[0]?.reason ?? set.skipped[0]?.reason;
  const first = set.points[0];
  if (missing || !first) throw new ScriptRunError(`${what}: ${name} has nothing to hang from. ${missing ?? "No slab, deck or beam is above it."} Give the rods a length instead.`);
  const into = set.points.find((p) => p.openingDistanceMm === 0);
  if (into) throw new ScriptRunError(`${what}: a rod of ${name} meets an opening in ${into.hostSlabId}. Move the hanger, or give the rods a length.`);
  if (set.points.some((p) => Math.abs(p.dropMm - first.dropMm) > 2)) throw new ScriptRunError(`${what}: the rods of ${name} would need different lengths (${set.points.map((p) => lengthText(p.dropMm, unitSystemOf(model))).join(" and ")} to the structure). Move it clear of the beam or step, or give one length.`);
  const base = numberOf(definition, ROD_BASE, part.values) ?? 0;
  return first.dropMm - base;
}

export function setRodLength(ctx: ScriptContext, spec: SetRodLengthSpec): readonly { readonly id: string; readonly rodLengthMm: number }[] {
  const what = "routes.setRodLength";
  assertKnownOptions(spec, ROD_KEYS, what);
  const ids = typeof spec.hangers === "string" ? [spec.hangers] : [...spec.hangers];
  if (ids.length === 0) throw new ScriptRunError(`${what} needs at least one hanger.`);
  const { rods } = spec;
  const work = (model: ModelState) => ids.map((id) => {
    const part = model.elements[id];
    if (part?.kind !== "part") throw new ScriptRunError(`${what}: "${id}" is not a placed part in the model.`);
    const type = model.elements[part.typeId];
    if (type?.kind !== "part_type") throw new ScriptRunError(`${what}: ${part.mark || id}'s type isn't in the model.`);
    rodParam(type.definition, what);
    const length = rods === "to_structure" ? lengthToStructure(model, part, type.definition, what) : measureIn(rods, "mm");
    return { id, rodLengthMm: checkRod(model, type.definition, length, what) };
  });
  const lengths = rods === "to_structure" ? onCompleteWorking(ctx, what, work) : onWorking(ctx, what, work);
  for (const { id, rodLengthMm } of lengths) ctx.edit({ type: "set_parameters", id, scope: "instance", values: { [ROD_LENGTH]: rodLengthMm } });
  return lengths;
}

/** The smallest library clevis the pipe fits in. */
function clevisFor(seg: RunSegment, what: string): string {
  const od = drawnWidth(seg.size);
  if (seg.domain !== "pipe") throw new ScriptRunError(`${what}: name a \`type\` for a ${seg.domain} run. Only pipe has a library clevis; builtin:hanger-trapeze-24@1 carries any run.`);
  const fits = builtinPartTypes()
    .filter((t) => t.id.startsWith("builtin:hanger-clevis-"))
    .map((t) => ({ id: t.id, od: numberOf(t.definition, "pipe_od") ?? 0 }))
    .filter((t) => t.od >= od - 1)
    .sort((a, b) => a.od - b.od)[0];
  if (!fits) throw new ScriptRunError(`${what}: no library clevis takes a ${sizeLabel(seg.size)} pipe. Name a trapeze \`type\`, such as builtin:hanger-trapeze-24@1.`);
  return fits.id;
}

export function placeHanger(ctx: ScriptContext, spec: PlaceHangerSpec): PlacedHanger {
  const what = "routes.placeHanger";
  assertKnownOptions(spec, HANGER_KEYS, what);
  const typeId = spec.type ?? onWorking(ctx, what, (model) => clevisFor(straightRun(model, spec.segment, what), what));
  const typeRef = partTypeRef(ctx, typeId, what);
  const partId = spec.id ?? ctx.id("hanger");
  const { rods } = spec;
  const place = onWorking(ctx, what, (model) => {
    const seg = straightRun(model, spec.segment, what);
    const atMm = stationOf(model, seg, spec, what);
    const pinned = model.elements[typeId];
    const definition = pinned?.kind === "part_type" ? pinned.definition : typeRef.partType;
    if (!definition) throw new ScriptRunError(`${what}: part type "${typeId}" isn't in the model.`);
    const u = segmentAxis(seg);
    if (Math.abs(u.z) > 0.1) throw new ScriptRunError(`${what}: ${seg.id} is too steep for a hanger. A riser takes a clamp at its floor.`);
    const outside = drawnWidth(seg.size);
    const clevis = numberOf(definition, "pipe_od");
    const strut = numberOf(definition, "width");
    const text = (mm: number) => lengthText(mm, unitSystemOf(model));
    if (clevis !== null && outside > clevis + 1) throw new ScriptRunError(`${what}: ${definition.typeName} is too small for ${seg.id}, which is ${text(outside)} across.`);
    if (clevis === null && strut !== null && outside > strut) throw new ScriptRunError(`${what}: a ${text(strut)} strut is too short for ${seg.id}, which is ${text(outside)} across.`);
    const length = rods === "to_structure" ? null : checkRod(model, definition, measureIn(rods, "mm"), what);
    rodParam(definition, what);
    // A clevis's strap lies along the pipe; a strut lies across it and carries the underside.
    const along = (Math.atan2(u.y, u.x) * 180) / Math.PI;
    const z = seg.start.z + u.z * atMm - (clevis === null ? outsideDepth(seg) / 2 : 0);
    return {
      levelId: seg.levelId,
      position: { x: seg.start.x + u.x * atMm, y: seg.start.y + u.y * atMm },
      offsetMm: z,
      rotationDeg: clevis === null ? along + 90 : along,
      zone: seg.partition?.zone,
      length,
    };
  });
  ctx.edit({
    type: "place_part", partId, ...typeRef, levelId: place.levelId, position: place.position, offsetMm: place.offsetMm, rotationDeg: place.rotationDeg,
    ...(place.zone ? { zone: place.zone } : {}),
    ...(spec.mark ? { mark: spec.mark } : {}),
    ...(place.length !== null ? { values: { [ROD_LENGTH]: place.length } } : {}),
  });
  ctx.edit({ type: "set_run_support", partId, segmentId: spec.segment });
  const rodLengthMm = place.length ?? setRodLength(ctx, { hangers: partId, rods: "to_structure" })[0]?.rodLengthMm ?? 0;
  return { id: partId, typeId, rodLengthMm };
}

const outsideDepth = (seg: RunSegment): number => seg.size.shape === "rect" || seg.size.shape === "oval" ? seg.size.height : drawnWidth(seg.size);

export function placeConduitBox(ctx: ScriptContext, spec: PlaceConduitBoxSpec): PlacedConduitBox {
  const what = "electrical.placeConduitBox";
  assertKnownOptions(spec, BOX_KEYS, what);
  const prefix = spec.id ?? ctx.id("box");
  const { typeId, commands } = onWorking(ctx, what, (model) => {
    const seg = straightRun(model, spec.segment, what);
    const { size } = seg;
    if (size.shape !== "conduit") throw new ScriptRunError(`${what}: ${seg.id} is not a conduit. Its boxes go on conduit only.`);
    const kind = spec.kind ?? (size.tradeSizeMm > 26 ? "pull" : "junction");
    const chosen = spec.type ?? builtinPartTypes().find((t) => t.id.startsWith(`builtin:conduit-${kind}-box-`) && Math.abs((numberOf(t.definition, "conduit_size") ?? 0) - size.tradeSizeMm) < 0.5)?.id;
    if (!chosen) throw new ScriptRunError(`${what}: the library has no ${kind} box with ${sizeLabel(size)} hubs. Use the other \`kind\`, or name your own \`type\`.`);
    const { partType } = partTypeRef(ctx, chosen, what);
    const plan = insertPartOnRun(model, {
      runId: seg.id, atMm: stationOf(model, seg, spec, what), partDefinitionId: chosen, idPrefix: prefix,
      ...(partType ? { partType } : {}), ...(spec.mark ? { mark: spec.mark } : {}),
    });
    if ("refused" in plan) throw new ScriptRunError(`${what}: ${plan.refused}.`);
    return { typeId: chosen, commands: plan };
  });
  for (const command of commands) ctx.editSteps(command);
  const id = `${prefix}-part`;
  return { id, typeId, before: spec.segment, after: `${prefix}-cut-s1`, connector: (connectorId) => ({ kind: "part", partId: id, connectorId }) };
}
