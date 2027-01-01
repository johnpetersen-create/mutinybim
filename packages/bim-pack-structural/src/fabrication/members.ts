// SPDX-License-Identifier: Apache-2.0
import type { BimElement, ModelState, Vec2 } from "@permitzip/bim-kernel/types";
import { elementPlacementOf, elementTypeValue, type PackReadScope } from "@permitzip/bim-pack/runtime";
import { STANDARD_GRAVITY, to } from "@permitzip/bim-units";
import { frameOf, steelSectionOf, type FrameBeam } from "../frame";
import { SAME_MM } from "./request";

/**
 * The beam and its two columns as the model has them. The model is the only source of their place, section and grade.
 * Anything on them this package cannot carry onto a drawing is refused by name, so a cope, camber or roll is never
 * dropped without a word.
 */
export interface MemberSectionMm { readonly name: string; readonly depth: number; readonly flangeWidth: number; readonly webThickness: number; readonly flangeThickness: number; readonly massKgPerM: number }
export interface FabricationColumn { readonly id: string; readonly name: string; readonly section: MemberSectionMm; readonly grade: string; readonly at: Vec2; readonly baseZ: number; readonly topZ: number; readonly rotationDeg: number }
export interface FabricationMembers {
  readonly beam: { readonly id: string; readonly name: string; readonly section: MemberSectionMm; readonly grade: string; readonly start: Vec2; readonly end: Vec2; readonly topZ: number };
  readonly columns: readonly [FabricationColumn, FabricationColumn];
  readonly notes: readonly string[];
}
export interface MemberRefs { readonly beam: string; readonly startColumn: string; readonly endColumn: string; readonly beamGrade?: string | undefined; readonly columnGrade?: string | undefined }

export const MEMBER_KINDS = ["level", "beam", "column", "element_type"] as const;
/** Fields that say who, when and why, and the ones read below. Any other field is refused. */
const COMMON = ["id", "kind", "version", "authoredRev", "sourceNotice", "partition", "groupId", "phaseCreated", "phaseDemolished", "classId", "classSource", "typeId", "values", "placement", "locked", "schemaVersion", "classification", "constructionStageId", "installStatus"];
const FIELDS = { beam: new Set([...COMMON, "sectionName", "start", "end", "widthMm", "depthMm", "depthMeasured"]), column: new Set([...COMMON, "material", "position", "size", "height"]) };
const VALUES = new Set(["mark", "material.id", "struct.section", "struct.grade", "struct.start_support", "struct.end_support", "struct.elastic_modulus", "struct.serviceability.relative_deflection_limit", "struct.serviceability.absolute_deflection_limit"]);
const BEAM_PLACE = new Set(["kind", "levelId", "start", "end", "startOffsetMm", "endOffsetMm", "lateral", "vertical", "rollDeg"]);
const COLUMN_PLACE = new Set(["kind", "levelId", "position", "offsetMm", "rotationDeg", "topLevelId", "topOffsetMm"]);

const near = (a: number, b: number, t = SAME_MM): boolean => Math.abs(a - b) <= t;
const extra = (o: object, known: ReadonlySet<string>): string[] => Object.entries(o).filter(([k, v]) => v !== undefined && !known.has(k)).map(([k]) => k);

/** `scope` says how much of the model a script holds. Leave it out only for the whole model. */
export function readMembers(model: Pick<ModelState, "elements">, refs: MemberRefs, scope?: PackReadScope): { readonly members: FabricationMembers } | { readonly problems: readonly string[] } {
  const elements = model.elements, problems: string[] = [], notes: string[] = [];
  const no = (words: string): null => { problems.push(words); return null; };
  const missing = scope ? MEMBER_KINDS.filter((k) => !scope.holdsAll(k)) : [];
  if (missing.length) return { problems: [`this looks for other members on the beam, so it needs every ${missing.join(", ")}. Add ${missing.map((k) => `"${k}"`).join(", ")} to the script's reads.kinds`] };

  const common = (id: string, kind: "beam" | "column"): { readonly el: BimElement; readonly name: string; readonly section: MemberSectionMm; readonly grade: string } | null => {
    const el = Object.hasOwn(elements, id) ? elements[id] : undefined;
    if (el?.kind !== kind) return no(`${id} is not a ${kind} in the model`);
    const before = problems.length;
    if (el.classId !== `struct.${kind}_steel`) no(`${id} is not a steel ${kind}`);
    if (el.phaseDemolished !== undefined) no(`${id} is to be demolished`);
    const type = el.typeId === undefined ? undefined : elements[el.typeId];
    if (el.typeId !== undefined && type?.kind !== "element_type") no(`${id}'s type ${el.typeId} is not in the model`);
    const values = { ...(type?.kind === "element_type" ? type.values : {}), ...el.values };
    const unknown = [...extra(el, FIELDS[kind]), ...extra(values, VALUES)];
    if (unknown.length) no(`${id} has ${unknown.join(", ")}, which this package cannot put on a drawing`);
    const s = steelSectionOf(elements, el);
    if (!s) no(`${id}'s section is not a wide flange in Mutiny's catalog`);
    else if ("stated" in s) no(`${id}'s section ${s.id} has its own typed dimensions. Only catalog sections are covered`);
    const inModel = elementTypeValue(elements, el, "struct.grade"), given = kind === "beam" ? refs.beamGrade : refs.columnGrade;
    const modelGrade = typeof inModel === "string" && inModel.trim() ? inModel.trim() : undefined;
    if (inModel !== undefined && modelGrade === undefined) no(`${id}'s grade in the model is not a text`);
    if (modelGrade !== undefined && !/^[\x20-\x7e]{1,40}$/.test(modelGrade)) no(`${id}'s grade "${modelGrade}" has characters a machine file cannot hold`);
    if (modelGrade !== undefined && given !== undefined && modelGrade !== given) no(`${id}'s grade is ${modelGrade} in the model and ${given} in the request`);
    const grade = modelGrade ?? given;
    if (grade === undefined) no(`${id} has no grade in the model. Set struct.grade on it or give ${kind}Grade`);
    const mark = elementTypeValue(elements, el, "mark");
    const name = typeof mark === "string" && mark.trim() ? mark.trim() : id;
    if (name === id) notes.push(`${id} has no mark in the model, so the sheets name it by its ID`);
    if (!s || grade === undefined || problems.length > before) return null;
    return { el, name, grade, section: {
      name: s.id, depth: to(s.depth, "mm"), flangeWidth: to(s.flangeWidth, "mm"), webThickness: to(s.webThickness, "mm"), flangeThickness: to(s.flangeThickness, "mm"), massKgPerM: to(s.weight, "N/m") / STANDARD_GRAVITY,
    } };
  };
  const b = common(refs.beam, "beam"), a = common(refs.startColumn, "column"), z = common(refs.endColumn, "column");
  if (!b || !a || !z) return { problems };

  const frame = frameOf(model), beam = frame.beams.find((x) => x.id === refs.beam);
  const place = elementPlacementOf(elements, b.el)?.placement;
  if (!beam || place?.kind !== "line" || beam.dropMm === null || beam.verticalDepthMm === null) return { problems: [`${refs.beam} has no place on a level`] };
  const odd = extra(place, BEAM_PLACE);
  if (odd.length) no(`${refs.beam}'s placement has ${odd.join(", ")}, which is not covered`);
  if (place.rollDeg !== undefined && place.rollDeg !== 0) no(`${refs.beam} is rolled ${place.rollDeg} degrees. Only an upright beam is covered`);
  if (place.lateral !== "center") no(`${refs.beam} is placed by its ${place.lateral}. Only a beam centered on its line is covered`);
  if (!near(beam.startZMm, beam.endZMm)) no(`${refs.beam} slopes. Only a level beam is covered`);
  const topZ = beam.startZMm - beam.dropMm + beam.verticalDepthMm;
  if (beam.invalidStartSupport || beam.invalidEndSupport) no(`${refs.beam} names a support that is not an ID`);

  const column = (m: NonNullable<ReturnType<typeof common>>, end: "start" | "end"): FabricationColumn | null => {
    const c = frame.columns.find((x) => x.id === m.el.id), p = elementPlacementOf(elements, m.el)?.placement, tip = beam[end];
    if (!c || p?.kind !== "point") return no(`${m.el.id} is not an upright column placed at a point on a level`);
    const more = extra(p, COLUMN_PLACE);
    if (more.length) no(`${c.id}'s placement has ${more.join(", ")}, which is not covered`);
    const named = end === "start" ? beam.startSupportId : beam.endSupportId;
    if (named !== null && named !== c.id) no(`the model says ${beam.id}'s ${end} rests on ${named}, not ${c.id}`);
    if (!near(c.position.x, tip.x) || !near(c.position.y, tip.y)) return no(`${c.id} is not at ${beam.id}'s ${end}. The beam's line must run to the column's center`);
    if (c.baseZMm > topZ - b.section.depth || c.topZMm < topZ) no(`${c.id} does not reach the full depth of ${beam.id}`);
    return { id: c.id, name: m.name, section: m.section, grade: m.grade, at: c.position, baseZ: c.baseZMm, topZ: c.topZMm, rotationDeg: p.rotationDeg };
  };
  const first = column(a, "start"), last = column(z, "end");
  for (const words of othersOnBeam(frame.beams, elements, beam, b.section, topZ, [a.section.depth / 2, z.section.depth / 2])) no(words);
  for (const c of frame.columns) {
    if (c.id === refs.startColumn || c.id === refs.endColumn || elements[c.id]?.phaseDemolished !== undefined) continue;
    if (Math.abs(c.baseZMm - topZ) <= 50 && offLine(beam, c.position).off <= b.section.flangeWidth / 2 + c.radiusMm) no(`${c.id} stands on ${beam.id}. Its connection is not covered`);
  }
  if (problems.length || !first || !last) return { problems };
  return { members: { beam: { id: beam.id, name: b.name, section: b.section, grade: b.grade, start: beam.start, end: beam.end, topZ }, columns: [first, last], notes } };
}

/** How far a point is from the beam's line in plan, and how far along it. */
function offLine(beam: Pick<FrameBeam, "start" | "end">, p: Vec2): { readonly off: number; readonly along: number; readonly length: number } {
  const dx = beam.end.x - beam.start.x, dy = beam.end.y - beam.start.y, length = Math.hypot(dx, dy) || 1;
  const along = ((p.x - beam.start.x) * dx + (p.y - beam.start.y) * dy) / length, held = Math.min(length, Math.max(0, along));
  return { off: Math.hypot(p.x - beam.start.x - (dx / length) * held, p.y - beam.start.y - (dy / length) * held), along, length };
}

/** Other beams that rest on this one need holes this package would leave out. */
function othersOnBeam(beams: readonly FrameBeam[], elements: ModelState["elements"], beam: FrameBeam, section: MemberSectionMm, topZ: number, ends: readonly [number, number]): string[] {
  const out: string[] = [];
  for (const o of beams) {
    // Match the columns above. A removed secondary beam needs no connection in the final frame.
    if (o.id === beam.id || elements[o.id]?.phaseDemolished !== undefined) continue;
    const met = (["start", "end"] as const).some((end) => {
      if ((end === "start" ? o.startSupportId : o.endSupportId) === beam.id) return true;
      const at = offLine(beam, o[end]), under = (end === "start" ? o.startZMm : o.endZMm) - (o.dropMm ?? 0), over = under + (o.verticalDepthMm ?? 0);
      return at.off <= section.flangeWidth / 2 + 25.4 && at.along > ends[0] + SAME_MM && at.along < at.length - ends[1] - SAME_MM && over >= topZ - section.depth - 25.4 && under <= topZ + 25.4;
    });
    if (met) out.push(`${o.id} meets ${beam.id} between its ends. Its connection is not covered, and the beam's sheet would be missing its holes`);
  }
  return out;
}
