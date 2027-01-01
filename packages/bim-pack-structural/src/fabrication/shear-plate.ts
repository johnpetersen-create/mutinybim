// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, stockSizeText, unitSystemOf, type UnitSystem } from "@permitzip/bim-kernel";
import type { ModelState } from "@permitzip/bim-kernel/types";
import type { PackReadScope } from "@permitzip/bim-pack/runtime";
import { checkBuilt, checkNc1, checkSheet, expectedPieces, type Check } from "./checks";
import { coreSection, runCore, SHEAR_PLATE_SETTINGS, type CoreMember, type CoreState } from "./core.js";
import { readMembers, type FabricationMembers, type MemberSectionMm } from "./members";
import { requestProblems, schemaProblems, SHEAR_PLATE_REQUEST, type ShearPlateRequest } from "./request";

/**
 * Fabrication files for one beam with a single plate at each end: the model's members and a stated request in, two
 * drawings, two NC1 files, the lists and a report out. All or nothing: any problem leaves no file at all. Nothing is
 * stored in the model. An experiment, so every output says NOT FOR FABRICATION.
 */
export const FABRICATION_LABEL = "NOT FOR FABRICATION";
export const FABRICATION_NOTE = "Experimental output. TEMP marks are provisional and are not piece marks";
export const NOT_COVERED = [
  "No connection strength, bolt, weld or erection check was made, by AISC 360 or any other standard.",
  "The columns get no drawing or machine file. Their holes, welds and copes from other connections are not looked at.",
  "TEMP marks come from this one beam alone. They are not compared with any other piece in the model.",
  "Camber, shop tolerances, finish, bolt holes for erection and weld symbols are not on the drawings.",
  "The NC1 files were read back by a checker made for this package. No machine has read them.",
] as const;

export interface ShearPlateReport {
  readonly status: typeof FABRICATION_LABEL;
  readonly note: string;
  readonly result: "all checks passed";
  readonly request: ShearPlateRequest;
  readonly members: FabricationMembers;
  readonly pieces: readonly { readonly provisionalMark: string; readonly piece: "beam" | "plate"; readonly profile: string; readonly grade: string; readonly quantity: number; readonly lengthMm: number; readonly weightKg: number }[];
  readonly bolts: { readonly count: number; readonly diameterMm: number; readonly lengthMm: number; readonly grade: string };
  readonly checks: readonly { readonly check: string; readonly passed: true }[];
  /** The copied code's own rules of thumb, passed on as it words them. */
  readonly warnings: readonly string[];
  readonly notCovered: readonly string[];
}
export interface ShearPlatePackage { readonly report: ShearPlateReport; readonly files: readonly { readonly name: string; readonly data: Uint8Array | string }[] }
export type ShearPlateResult = ShearPlatePackage | { readonly problems: readonly string[] };

/** Both tables have to give a section the same sizes, or the drawing would show other steel than the model. */
function sectionProblems(id: string, s: MemberSectionMm, units: UnitSystem): readonly string[] {
  const c = coreSection(s.name);
  if (!c) return [`${id}'s section ${s.name} is not in the drawing code's table`];
  const off = (["depth", "flangeWidth", "webThickness", "flangeThickness"] as const).filter((k) => Math.abs(c[k] - s[k]) > 0.005);
  if (Math.abs(c.massKgPerM - s.massKgPerM) > 0.1) return [`${id}'s section ${s.name} weighs ${c.massKgPerM} kg/m in the drawing code's table and ${s.massKgPerM.toFixed(2)} in Mutiny's`];
  return off.map((k) => `${id}'s section ${s.name} has a ${k} ${fineLengthText(Math.abs(c[k] - s[k]), units)} different in the drawing code's table from Mutiny's`);
}

function coreState(m: FabricationMembers, r: ShearPlateRequest): CoreState {
  const { beam, columns } = m, plain = { phase: 1, holes: [], cuts: [] } as const;
  const members: CoreMember[] = [
    { ...plain, id: beam.id, type: "beam", name: beam.name, profile: beam.section.name, material: beam.grade, start: [beam.start.x, beam.start.y, beam.topZ], end: [beam.end.x, beam.end.y, beam.topZ], rotation: 0, position: "top" },
    // A column's depth runs along y at 0 degrees in Mutiny and along x in the copied code.
    ...columns.map((c): CoreMember => ({ ...plain, id: c.id, type: "column", name: c.name, profile: c.section.name, material: c.grade, start: [c.at.x, c.at.y, c.baseZ], end: [c.at.x, c.at.y, c.topZ], rotation: c.rotationDeg + 90, position: "middle" })),
  ];
  const left = [beam.start.y - beam.end.y, beam.end.x - beam.start.x] as const, onLeft = left[0] * r.plateSide[0] + left[1] * r.plateSide[1] > 0;
  const middle = r.firstBoltBelowBeamTop + ((r.boltRows - 1) * r.boltPitch) / 2;
  const params = {
    tp: r.plateThickness, width: r.plateWidth, plateGrade: r.plateGrade, edge: r.boltVerticalEdge, eh: r.boltLineFromColumn, ev: beam.section.depth / 2 - middle,
    boltD: r.boltDiameter, hole: r.holeDiameter, grade: r.boltGrade, boltL: r.boltLength, rows: r.boltRows, pitch: r.boltPitch, weld: r.weldSize, gap: r.beamEndGap, flip: onLeft ? 0 : 1,
    // Shapes this package does not cover, switched off by name.
    allowance: 0, girder: 0, full: 0, lift: 0, slot: 0, slotUp: 0, out: 0, plumb: 0, baseH: 0, baseW: 0, neckR: 0,
  };
  return {
    members, connections: (["start", "end"] as const).map((end, i) => ({ id: `plate-${end}`, type: "sheartab", beam: beam.id, end, column: columns[i === 0 ? 0 : 1].id, params })),
    footings: [], stairs: [], bolts: [], profiles: [], plant: [], levels: [], grids: { x: [], y: [] }, phases: [{ n: 1, name: "" }], numbering: { perPhase: false }, issues: [], seq: 1,
  };
}

/** `timeStamp` is printed on the drawings. Leave it out and they state no date. */
export function shearPlatePackage(model: Pick<ModelState, "elements" | "settings">, input: unknown, options: { readonly timeStamp?: string; readonly scope?: PackReadScope } = {}): ShearPlateResult {
  const parsed = SHEAR_PLATE_REQUEST.safeParse(input);
  if (!parsed.success) return { problems: schemaProblems(parsed.error) };
  const r = parsed.data, units = unitSystemOf(model), wrong = requestProblems(r, units), read = readMembers(model, r, options.scope);
  if ("problems" in read || wrong.length) return { problems: [...wrong, ...("problems" in read ? read.problems : [])] };
  const m = read.members, tables = [m.beam, ...m.columns].flatMap((x) => sectionProblems(x.id, x.section, units));
  const worked = expectedPieces(m, r);
  if ("problems" in worked || tables.length) return { problems: [...tables, ...("problems" in worked ? worked.problems : [])] };
  const e = worked.expected, fillet = coreSection(m.beam.section.name)?.rootRadius ?? 0, clear = m.beam.section.flangeThickness + fillet;
  if (r.plateTopBelowBeamTop < clear || r.plateTopBelowBeamTop + r.plateHeight > m.beam.section.depth - clear) return { problems: [`the plate runs into the curve between ${m.beam.id}'s web and flange`] };
  const date = options.timeStamp ?? null;
  if (date !== null && Number.isNaN(Date.parse(date))) return { problems: ["the time stamp is not a date"] };

  const state = coreState(m, r), given = state.connections[0]?.params ?? {}, unset = SHEAR_PLATE_SETTINGS.filter((k) => given[k] === undefined);
  if (unset.length) return { problems: [`the drawing code would choose its own ${unset.join(", ")}`] };
  const inches = r.drawingUnits === "feet_inches", origin = `Mutiny beam ${m.beam.name}, columns ${m.columns[0].name} and ${m.columns[1].name}`;
  let core: ReturnType<typeof runCore>;
  try {
    core = runCore({ state, beamId: m.beam.id, units: inches ? "ftin" : "mm", paper: r.paper, label: FABRICATION_LABEL, note: FABRICATION_NOTE, origin, date });
  } catch (error) {
    return { problems: [`the drawing code stopped: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const built = checkBuilt(core, e, m, r), failed = (checks: readonly Check[]) => checks.flatMap((c) => c.problems.map((p) => `${c.check}: ${p}`));
  const { beam, plate } = core.sheets ?? {};
  if (failed(built).length || !beam || !plate || !("pdf" in beam) || !("pdf" in plate)) {
    return { problems: [...failed(built), ...[beam, plate].flatMap((s) => (s?.refused ? [s.refused] : [])), ...(core.sheets ? [] : ["no drawings were made"])] };
  }
  const size = (mm: number): string => (inches ? inchText(mm) : String(mm)), bold = [FABRICATION_LABEL, FABRICATION_NOTE, origin];
  const checks = [
    ...built,
    checkNc1(beam.nc1, e.beam, beam.mark, FABRICATION_LABEL), checkNc1(plate.nc1, e.plate, plate.mark, FABRICATION_LABEL),
    checkSheet(beam.pdf, beam.nc1, e.beam, [...bold, beam.mark, e.beam.grade, "1", `${e.beam.holes.length} x Ø${size(r.holeDiameter)} in the web`], "Beam drawing", inches),
    checkSheet(plate.pdf, plate.nc1, e.plate, [...bold, plate.mark, e.plate.grade, "2", `${r.boltRows} x Ø${size(r.holeDiameter)} in the plate`, `Weld: ${size(r.weldSize)}${inches ? "" : " mm"} fillet, Both sides of the tab to the column`], "Plate drawing", inches),
    checkLists(core.lists, [beam.mark, plate.mark], r, size),
  ];
  const problems = failed(checks);
  if (problems.length) return { problems };
  const weight = (id: string | undefined): number => Number((core.parts.find((p) => p.id === id)?.weightKg ?? 0).toFixed(3)), first = core.parts.find((p) => p.type === "plate");
  const report: ShearPlateReport = {
    status: FABRICATION_LABEL, note: `${FABRICATION_NOTE}.`, result: "all checks passed", request: r, members: m,
    pieces: [
      { provisionalMark: beam.mark, piece: "beam", profile: m.beam.section.name, grade: m.beam.grade, quantity: 1, lengthMm: Number(e.beam.lengthMm.toFixed(3)), weightKg: weight(m.beam.id) },
      { provisionalMark: plate.mark, piece: "plate", profile: `${stockSizeText(r.plateThickness, inches ? "imperial" : "metric")} x ${stockSizeText(r.plateWidth, inches ? "imperial" : "metric")} plate`, grade: r.plateGrade, quantity: 2, lengthMm: Number(e.plate.lengthMm.toFixed(3)), weightKg: weight(first?.id) },
    ],
    bolts: { count: core.bolts.length, diameterMm: r.boltDiameter, lengthMm: r.boltLength, grade: r.boltGrade },
    checks: checks.map((c) => ({ check: c.check, passed: true })),
    warnings: [...m.notes, ...core.warnings.map((w) => `${w.ref}: ${w.text} (a rule of thumb in the drawing code, not an AISC check)`)],
    notCovered: NOT_COVERED,
  };
  const stem = (piece: string, mark: string) => `NOT-FOR-FABRICATION_${piece}_${mark}`;
  return { report, files: [
    { name: `${stem("beam", beam.mark)}.pdf`, data: beam.pdf }, { name: `${stem("plate", plate.mark)}.pdf`, data: plate.pdf },
    { name: `${stem("beam", beam.mark)}.nc1`, data: beam.nc1 }, { name: `${stem("plate", plate.mark)}.nc1`, data: plate.nc1 },
    { name: "NOT-FOR-FABRICATION_material-and-bolts.csv", data: core.lists },
    { name: "NOT-FOR-FABRICATION_validation-report.json", data: `${JSON.stringify(report, null, 2)}\n` },
  ] };
}

/** An exact number of sixteenths, as the sheets write it. The request was refused earlier if it was not one. */
function inchText(mm: number): string {
  const n = Math.round((mm / 25.4) * 16), rest = n % 16, whole = Math.floor(n / 16);
  let top = rest, under = 16;
  while (top && top % 2 === 0) { top /= 2; under /= 2; }
  return `${[whole || !rest ? String(whole) : "", rest ? `${top}/${under}` : ""].filter(Boolean).join(" ")}"`;
}

function checkLists(csv: string, marks: readonly [string, string], r: ShearPlateRequest, size: (mm: number) => string): Check {
  const rows = csv.split("\r\n").map((l) => [...l.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,"]*))(?=,|$)/g)].map((m) => (m[1] ?? m[2] ?? "").replaceAll("\"\"", "\""))), problems: string[] = [];
  const [beam, plate] = marks.map((k) => rows.filter((q) => q[0] === k)), bolts = rows.filter((q) => q[0] === "Bolt");
  if (!csv.startsWith(FABRICATION_LABEL)) problems.push("is not labeled");
  if (beam?.length !== 1 || beam[0]?.[5] !== "1" || plate?.length !== 1 || plate[0]?.[5] !== "2" || rows.filter((q) => q[0]?.startsWith("TEMP-")).length !== 2) problems.push("does not list one beam and two plates");
  if (bolts.length !== 1 || bolts[0]?.slice(1).join("|") !== [size(r.boltDiameter), size(r.boltLength), r.boltGrade, String(2 * r.boltRows)].join("|")) problems.push("does not list the bolts asked for");
  return { check: "Material and bolt lists, read back from the file", problems };
}
