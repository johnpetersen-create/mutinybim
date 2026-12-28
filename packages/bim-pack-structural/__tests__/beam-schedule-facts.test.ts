/**
 * @jest-environment node
 *
 * The beam and column schedules state only what the model holds: a plain
 * rectangular beam's own depth, no force where nothing was calculated, and a
 * grade label that fits any material. Synthetic frames only.
 */
import { scheduleV2Paper, tagFieldValue, type Beam, type BimElement, type Column, type Component, type ElementTypeElement, type ModelState, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { installedFirstPartyPacks, PackSet, packFieldRegistry, withPackSet } from "@permitzip/bim-pack";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-kernel/packs";
import { to } from "@permitzip/bim-units";
import { BEAM_SCHEDULE, COLUMN_SCHEDULE, STRUCTURAL_FIELD_PROVIDER, STRUCTURAL_READS, structuralLoadPath, type LoadPathResult } from "../src";
import { spreadFootingSheetSpec } from "../src/footing-sheet";
import { FT, GROUND, ROOF, twoBayFrame } from "./two-bay-frame";

const IN = 25.4;
const SET = PackSet.create([...installedFirstPartyPacks()]);
const inPack = <T,>(fn: () => T): T => withPackSet(SET, fn);

type Over<T> = Partial<Omit<T, "kind" | "id">>;
const base = { version: 1, authoredRev: {} } as const;

/** A plain 3 × 11 1/4 in. beam on the roof level, 12 ft long, far from the steel frame. */
function plainBeam(id: string, y: number, over: Over<Beam> = {}): BimElement {
  const start = { x: 0, y: y * FT };
  const end = { x: 12 * FT, y: y * FT };
  return { ...base, id, kind: "beam", sectionName: "Beam", start, end, widthMm: 3 * IN, depthMm: 11.25 * IN, values: { mark: id }, placement: { kind: "line", levelId: ROOF, start, end, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" }, ...over } as unknown as BimElement;
}

function plainColumn(id: string, x: number, y: number, over: Over<Column> = {}): BimElement {
  const at = { x: x * FT, y: y * FT };
  return { ...base, id, kind: "column", material: "concrete", position: at, size: { x: 12 * IN, y: 12 * IN }, values: { mark: id }, placement: { kind: "line", levelId: GROUND, start: at, end: at, startOffsetMm: 0, endOffsetMm: 15 * FT, lateral: "center", vertical: "bottom", topLevelId: ROOF }, ...over } as unknown as BimElement;
}

function pad(id: string, x: number, y: number): BimElement {
  const position = { x: x * FT, y: y * FT };
  return { ...base, id, kind: "component", category: "footing", typeName: "Pad", position, size: { x: 4 * FT, y: 4 * FT }, rotationDeg: 0, classId: "struct.footing_pad", values: { mark: id }, placement: { kind: "point", levelId: GROUND, position, offsetMm: 0, rotationDeg: 0 } } as unknown as Component;
}

function weight(id: string, on: string, stationFt: number, lb = 1000): BimElement {
  return { ...base, id, kind: "part", typeId: "type-rtu", levelId: ROOF, position: { x: stationFt * FT, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: id, values: { weight: lb }, host: { kind: "element", elementId: on, stationMm: stationFt * FT } } as unknown as BimElement;
}

function frame(...added: readonly BimElement[]): ModelState {
  const m = twoBayFrame();
  return { ...m, elements: { ...m.elements, ...Object.fromEntries(added.map((e) => [e.id, e])) } };
}

function read(m: ModelState, id: string, path: string) {
  const el = m.elements[id]!;
  const field = packFieldRegistry(SET).field(("classId" in el && el.classId) || (el.kind === "column" ? "struct.column" : "struct.beam"), path);
  if (!field?.read) throw new Error(`missing ${path}`);
  return inPack(() => field.read!(el, { elements: m.elements, connectorToleranceMm: m.settings.connectorToleranceMm }));
}

/** One printed row by mark, as heading → text. */
function printed(m: ModelState, definition: ScheduleDefinitionV2, mark: string): Record<string, string> {
  const paper = inPack(() => scheduleV2Paper(m, definition));
  if (paper.kind !== "list") throw new Error("expected a list");
  const { headings, rows } = paper.table.evaluated;
  const row = rows.find((r) => r[0] === mark);
  if (!row) throw new Error(`no row ${mark}`);
  return Object.fromEntries(headings.map((h, i) => [h, row[i] ?? ""]));
}

const beamOf = (r: LoadPathResult, id: string) => r.beams.find((b) => b.id === id)!;

it("shares the tag's steel section or piece mark with schedules and leaves an unmarked plain beam blank", () => {
  const m = frame(
    plainBeam("PC", 100, { classId: "struct.beam_precast", values: { mark: "PC-1", "struct.section": "RB24/16" } }),
    plainBeam("empty", 110, { values: {} }),
  );
  for (const [id, label] of [["B1", "W16X26"], ["PC", "PC-1"], ["empty", null]] as const) {
    expect(read(m, id, "struct.beam_label")).toBe(label);
    expect(inPack(() => tagFieldValue(m, m.elements[id]!, "struct.beam_label"))).toBe(label ?? "");
  }
});

describe("beam depth", () => {
  it("prints a plain rectangular beam's own depth beside its width", () => {
    const m = frame(plainBeam("PB", 100));
    expect(read(m, "PB", "width")).toBeCloseTo(3 * IN, 6);
    expect(read(m, "PB", "depth")).toBeCloseTo(11.25 * IN, 6);
    expect(printed(m, BEAM_SCHEDULE, "PB").DEPTH).toMatch(/11 1\/4/);
  });

  it("reads both dimensions from the type when the beam states none, as the beam is drawn and measured", () => {
    const type: ElementTypeElement = { ...base, id: "type-pb", kind: "element_type", name: "3x12", forKinds: ["beam"], size: { widthMm: 3 * IN, depthMm: 11.25 * IN } } as unknown as ElementTypeElement;
    const m = frame(type, plainBeam("PB", 100, { typeId: "type-pb" as never, widthMm: undefined, depthMm: undefined }));
    expect(read(m, "PB", "width")).toBeCloseTo(3 * IN, 6);
    expect(read(m, "PB", "depth")).toBeCloseTo(11.25 * IN, 6);
  });

  it("never prints the drawing default for a beam with no stated size", () => {
    const m = frame(plainBeam("PB", 100, { widthMm: undefined, depthMm: undefined }));
    expect([read(m, "PB", "width"), read(m, "PB", "depth")]).toEqual([null, null]);
  });

  it("keeps the section's depth over a stored box, and leaves an unresolved steel section blank", () => {
    const steel = (section: string) => ({ classId: "struct.beam_steel", values: { mark: "PB", "struct.section": section } }) as Over<Beam>;
    expect(read(frame(plainBeam("PB", 100, steel("W16X26"))), "PB", "depth")).toBeCloseTo(15.7 * IN, 6);
    expect(read(frame(plainBeam("PB", 100, steel("W99X999"))), "PB", "depth")).toBeNull();
    const precast = { classId: "struct.beam_precast", values: { mark: "PB", "struct.section": "RB24/16" } } as Over<Beam>;
    expect(read(frame(plainBeam("PB", 100, precast)), "PB", "depth")).toBeCloseTo(24 * IN, 6);
  });
});

describe("forces that were never calculated", () => {
  it("leaves a beam with no counted load blank instead of printing zero", () => {
    const m = frame(plainBeam("PB", 100));
    const beam = beamOf(inPack(() => structuralLoadPath(m)), "PB");
    expect(beam.loadCounted).toBe(false);
    for (const path of ["max_moment", "max_shear", "end_reaction"]) expect(read(m, "PB", path)).toBeNull();
    expect(printed(m, BEAM_SCHEDULE, "PB")).toMatchObject({ "MAX MOMENT": "", "END REACTION": "" });
    expect(printed(m, BEAM_SCHEDULE, "B2")["MAX MOMENT"]).toMatch(/kip-ft/);
  });

  it("prints a calculated zero: a load right over a support bends nothing", () => {
    const m = frame(plainBeam("PB", 100), weight("W-1", "PB", 0));
    const beam = beamOf(inPack(() => structuralLoadPath(m)), "PB");
    expect(beam.loadCounted).toBe(true);
    expect(read(m, "PB", "max_moment")).toBe(0);
    expect(to(beam.startReaction.total, "lbf")).toBeCloseTo(1000, 6);
    expect(printed(m, BEAM_SCHEDULE, "PB")["MAX MOMENT"]).toMatch(/^0(\.0+)? /);
  });

  it("counts a girder whose supported beam was calculated, even where the reaction it receives is zero", () => {
    const girder = plainBeam("PG", 100);
    const from = { x: 6 * FT, y: 100 * FT };
    const end = { x: 6 * FT, y: 110 * FT };
    const line = { start: from, end, placement: { kind: "line", levelId: ROOF, start: from, end, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" } } as unknown as Over<Beam>;
    const secondary = plainBeam("PS", 100, { ...line, values: { mark: "PS", "struct.start_support": "PG" } });
    // The weight stands at the far end, so the end on the girder reacts with a calculated zero.
    const loaded = inPack(() => structuralLoadPath(frame(girder, secondary, weight("W-1", "PS", 10))));
    expect(beamOf(loaded, "PS").startSupport).toMatchObject({ kind: "girder", id: "PG" });
    expect(beamOf(loaded, "PG")).toMatchObject({ loadCounted: true, maxMoment: 0 });
    expect(beamOf(inPack(() => structuralLoadPath(frame(girder, secondary))), "PG").loadCounted).toBe(false);
  });

  it("follows the same rule down through columns and footings", () => {
    const bare = [plainBeam("PB", 100), plainColumn("PC1", 0, 100), plainColumn("PC2", 12, 100), pad("PF1", 0, 100), pad("PF2", 12, 100)];
    const keys = ["gravity_dead", "gravity_live", "gravity_equipment", "gravity_total"];
    const none = frame(...bare);
    for (const id of ["PC1", "PC2", "PF1", "PF2"]) expect(keys.map((k) => read(none, id, k))).toEqual([null, null, null, null]);
    expect(printed(none, COLUMN_SCHEDULE, "PC1")["GRAVITY LOAD"]).toBe("");
    const path = STRUCTURAL_READS[0]!;
    const answer = inPack(() => path.run(none, {}, WHOLE_MODEL_READ_SCOPE)) as unknown as LoadPathResult;
    expect(answer.footings.find((f) => f.id === "PF1")).toMatchObject({ columnIds: ["PC1"], load: null });

    // The weight stands over PC1: PC2's share is a calculated zero and prints.
    const loaded = frame(...bare, weight("W-1", "PB", 0));
    expect(to(inPack(() => structuralLoadPath(loaded)).columns.find((c) => c.id === "PC1")!.load.total, "lbf")).toBeCloseTo(1000, 6);
    for (const id of ["PC2", "PF2"]) expect(keys.map((k) => read(loaded, id, k))).toEqual([0, 0, 0, 0]);
    expect(printed(loaded, COLUMN_SCHEDULE, "PC2")["GRAVITY LOAD"]).toMatch(/^0(\.0+)? /);
  });

  it("carries the rule through a column that stands on another column", () => {
    const upper = plainColumn("PU", 0, 100, { placement: { kind: "line", levelId: ROOF, start: { x: 0, y: 100 * FT }, end: { x: 0, y: 100 * FT }, startOffsetMm: 0, endOffsetMm: 12 * FT, lateral: "center", vertical: "bottom" }, classId: "struct.column_steel", values: { mark: "PU", "struct.section": "W8X31" } } as unknown as Over<Column>);
    const lower = plainColumn("PC1", 0, 100);
    const weighed = frame(upper, lower, pad("PF1", 0, 100));
    expect(read(weighed, "PC1", "gravity_total")).toBeCloseTo(12 * 31 * 4.4482216152605, 3);
    expect(read(weighed, "PF1", "gravity_live")).toBe(0);
    expect(read(frame(lower, pad("PF1", 0, 100)), "PF1", "gravity_live")).toBeNull();
  });

  it("totals only what was calculated, and a formula on a blank force stays blank", () => {
    const m = frame(plainBeam("PB", 100));
    const definition: ScheduleDefinitionV2 = {
      ...BEAM_SCHEDULE,
      grandTotals: true,
      columns: [
        { id: "mark", kind: "field", path: "mark", heading: "MARK" },
        { id: "end_reaction", kind: "field", path: "end_reaction", heading: "END REACTION", total: true },
        { id: "depth", kind: "field", path: "depth", heading: "DEPTH" },
        { id: "half_depth", kind: "formula", expression: "{depth} / 2", heading: "HALF DEPTH" },
        { id: "half_reaction", kind: "formula", expression: "{end_reaction} / 2", heading: "HALF REACTION" },
      ],
    };
    expect(printed(m, definition, "PB")).toMatchObject({ "END REACTION": "", "HALF REACTION": "", "HALF DEPTH": expect.stringMatching(/5 5\/8/) });
    expect(printed(m, definition, "B2")["HALF REACTION"]).toMatch(/\d/);
    const total = (model: ModelState) => {
      const paper = inPack(() => scheduleV2Paper(model, definition));
      return paper.kind === "list" ? paper.table.evaluated.rows.at(-1) : undefined;
    };
    // The uncalculated beam adds nothing to the total.
    expect(total(m)?.[1]).toMatch(/\d.*kip/);
    expect(total(m)?.[1]).toBe(total(twoBayFrame())?.[1]);
  });

  it("refuses a footing check on a load nobody counted", () => {
    const options = { allowable_bearing_psf: 2000, bars_x_size: "#5", bars_x_count: 6 };
    const check = (m: ModelState) => inPack(() => spreadFootingSheetSpec(m, { subjectId: "PF1", options }));
    const bare = [plainBeam("PB", 100), plainColumn("PC1", 0, 100), pad("PF1", 0, 100)];
    expect(check(frame(...bare))).toEqual({ refused: expect.stringContaining("counts no load on PF1") });
    expect(check(frame(...bare, weight("W-1", "PB", 0)))).not.toHaveProperty("refused");
  });
});

describe("grade label", () => {
  it("names no material on the field every beam and column shares, and keeps its path", () => {
    const grade = STRUCTURAL_FIELD_PROVIDER.fields!.filter((f) => f.path === "grade");
    expect(grade).toHaveLength(1);
    expect(grade[0]).toMatchObject({ label: "Material grade", classes: ["struct.column", "struct.beam"] });
    const m = frame(plainBeam("PB", 100, { values: { mark: "PB", "struct.grade": "SP No. 2" } }));
    expect(printed(m, BEAM_SCHEDULE, "PB").GRADE).toBe("SP No. 2");
  });
});
