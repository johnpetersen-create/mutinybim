/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asElementId } from "@permitzip/bim-kernel";
import type { Command } from "@permitzip/bim-kernel/commands";
import type { ModelState } from "@permitzip/bim-kernel/types";
import { SHEAR_PLATE_FABRICATION_EXPORT_TARGET, SHEAR_PLATE_FABRICATION_READ } from "../src/fabrication";
import { printedMm, readNc1, readSheet, rowPlaces } from "../src/fabrication/checks";
import type * as Core from "../src/fabrication/core.js";
import type * as Fabrication from "../src/fabrication/shear-plate";
import { shearPlatePackage, type ShearPlatePackage } from "../src/fabrication/shear-plate";
import { REQUEST, shearPlateFrame, TOP, type FrameOptions } from "./shear-plate-kit";

const IN = 25.4;
const model = shearPlateFrame();
const made = (m: Pick<ModelState, "elements" | "settings"> = model, input: unknown = REQUEST): ShearPlatePackage => {
  const r = shearPlatePackage(m, input, { timeStamp: "2026-12-30T00:00:00Z" });
  if ("problems" in r) throw new Error(r.problems.join("\n"));
  return r;
};
const refused = (m: Pick<ModelState, "elements" | "settings">, input: unknown): string => {
  const r = shearPlatePackage(m, input);
  return "problems" in r ? r.problems.join("\n") : "NOT REFUSED";
};
const text = (p: ShearPlatePackage, end: string): string => { const f = p.files.find((q) => q.name.includes(end)); return typeof f?.data === "string" ? f.data : ""; };
const pdf = (p: ShearPlatePackage, piece: string): Uint8Array => { const f = p.files.find((q) => q.name.includes(piece) && q.name.endsWith(".pdf")); return f && typeof f.data !== "string" ? f.data : new Uint8Array(); };
const words = (p: ShearPlatePackage, piece: string): readonly string[] => readSheet(pdf(p, piece)).map((t) => t.text);
const beamNc1 = (p: ShearPlatePackage) => text(p, "beam_TEMP-b1.nc1"), plateNc1 = (p: ShearPlatePackage) => text(p, "plate_TEMP-p1.nc1");

describe("shear plate fabrication package", () => {
  // By hand from the published sizes: W18X35 is 17.7 x 6 x 0.300 x 0.425, W10X33 is 9.73 deep.
  it("cuts and drills the beam where the arithmetic says", () => {
    const f = readNc1(beamNc1(made()));
    expect(f.problems).toEqual([]);
    expect(f.header.slice(0, 5)).toEqual([5823.46, 449.58, 152.4, 10.79, 7.62]); // 240 - 9.73 - 2 x 0.5 = 229.27 in
    expect(f.holes.map((h) => [h.x, h.y, h.diameter])).toEqual([63.5, 5759.96].flatMap((x) => [182.88, 259.08, 335.28].map((y) => [x, y, 20.64])));
    expect(f).toMatchObject({ order: "NOT FOR FABRICATION", mark: "TEMP-b1", grade: "A992", quantity: 1 });
  });

  it("makes one plate, twice, with its holes 3 in from the column", () => {
    const f = readNc1(plateNc1(made()));
    expect(f.header.slice(0, 5)).toEqual([228.6, 127, 0, 0, 11.11]);
    expect(f.holes.map((h) => [h.x, h.y, h.diameter])).toEqual([[38.1, 76.2, 20.64], [114.3, 76.2, 20.64], [190.5, 76.2, 20.64]]);
    expect(f).toMatchObject({ order: "NOT FOR FABRICATION", mark: "TEMP-p1", grade: "A36", quantity: 2 });
  });

  it("prints the sizes on the drawings, 1 1/2 in as 1 1/2 in", () => {
    const beam = words(made(), "beam"), plate = words(made(), "plate");
    expect(beam).toEqual(expect.arrayContaining(["NOT FOR FABRICATION", "19'-1 1/4\"", "2 1/2\"", "1'-5 11/16\"", "2 @ 3\" = 6\"", "6 x Ø13/16\" in the web"]));
    expect(plate).toEqual(expect.arrayContaining(["NOT FOR FABRICATION", "9\"", "5\"", "1 1/2\"", "2 @ 3\" = 6\"", "2\"", "3\"", "Weld: 5/16\" fillet, Both sides of the tab to the column"]));
    expect(plate).not.toContain("1 9/16\"");
  });

  it("lists two plates and six bolts, and marks every file", () => {
    const p = made(), csv = text(p, ".csv");
    expect(csv).toContain('\r\nBolt,"3/4""","2""",A325,6\r\n');
    expect(csv).toContain('\r\nTEMP-p1,plate,"PL7/16""x5""",A36,"9""",2,5.6,11.2\r\n');
    expect(csv).not.toContain("Assembly");
    expect(p.files.map((f) => f.name).filter((n) => !n.startsWith("NOT-FOR-FABRICATION_"))).toEqual([]);
    for (const f of p.files) expect(typeof f.data === "string" ? f.data : readSheet(f.data).map((t) => t.text).join("\n")).toContain("NOT FOR FABRICATION");
    for (const f of p.files) expect(typeof f.data === "string" ? f.data : Buffer.from(f.data).toString("latin1")).toContain("TEMP-");
    expect(p.report).toMatchObject({ status: "NOT FOR FABRICATION", bolts: { count: 6, grade: "A325" } });
  });

  it("gives the same bytes every time, with other work between, and takes the date from the caller", () => {
    const first = made();
    made(shearPlateFrame({ beam: "W16X26" }), { ...REQUEST, plateSide: [1, 0], drawingUnits: "millimeters", plateThickness: 10, plateWidth: 130, plateHeight: 220, plateTopBelowBeamTop: 80, boltDiameter: 20, holeDiameter: 22, boltLength: 50, boltPitch: 70, boltVerticalEdge: 40, boltLineFromColumn: 75, firstBoltBelowBeamTop: 120, weldSize: 6, beamEndGap: 13, paper: "A3" });
    expect(made()).toEqual(first);
    const undated = shearPlatePackage(model, REQUEST);
    expect("files" in undated && Buffer.from(pdf(undated, "beam")).toString("latin1")).not.toContain("CreationDate");
  });

  it("does not change the model", () => {
    const before = JSON.stringify(model);
    made();
    expect(JSON.stringify(model)).toBe(before);
  });
});

describe("direction, side and units", () => {
  it.each([0, 37, 90, 180, 270].flatMap((turnDeg) => [1, -1].flatMap((side) => [0, 180].map((flip) => ({ turnDeg, side, flip })))))("holds for a beam at $turnDeg degrees, plates on side $side, columns turned $flip", ({ turnDeg, side, flip }) => {
    const turn = (turnDeg * Math.PI) / 180, plateSide = [-Math.sin(turn) * side, Math.cos(turn) * side];
    const p = made(shearPlateFrame({ turnDeg, columnTurn: turnDeg + 90 + flip, at: [5000, -3000] }), { ...REQUEST, plateSide });
    expect(readNc1(beamNc1(p)).holes).toEqual(readNc1(beamNc1(made())).holes);
  });

  it.each([["W16X26", 6000], ["W21X44", 9144], ["W24X55", 12000]])("holds for %s over %d mm, in both units", (beam, span) => {
    for (const drawingUnits of ["feet_inches", "millimeters"] as const) {
      const metric = { plateThickness: 10, plateWidth: 130, plateHeight: 220, plateTopBelowBeamTop: 60, boltDiameter: 20, holeDiameter: 22, boltLength: 50, boltPitch: 70, boltVerticalEdge: 40, boltLineFromColumn: 75, firstBoltBelowBeamTop: 100, weldSize: 6, beamEndGap: 13 };
      const f = readNc1(beamNc1(made(shearPlateFrame({ beam, span }), { ...REQUEST, drawingUnits, ...(drawingUnits === "millimeters" ? metric : {}) })));
      expect(f.holes).toHaveLength(6);
    }
  });
});

describe("what it refuses", () => {
  const { plateThickness: _, ...noThickness } = REQUEST;
  it.each<[string, unknown, RegExp]>([
    ["a missing size", noThickness, /plateThickness/],
    ["a size that is not a number", { ...REQUEST, boltPitch: Number.NaN }, /boltPitch/],
    ["a negative size", { ...REQUEST, weldSize: -6 }, /weldSize/],
    ["an extra setting", { ...REQUEST, slot: 5 }, /slot/],
    ["no source", { ...REQUEST, source: " " }, /source/],
    ["a grade a machine file cannot hold", { ...REQUEST, plateGrade: "S355µ" }, /plateGrade/],
    ["nothing", undefined, /request/],
    ["a height that disagrees with the bolts", { ...REQUEST, plateHeight: 10 * IN }, /plateHeight/],
    ["a first bolt that disagrees with the plate", { ...REQUEST, firstBoltBelowBeamTop: 5 * IN }, /firstBoltBelowBeamTop/],
    ["a hole no larger than its bolt", { ...REQUEST, holeDiameter: 0.75 * IN }, /holeDiameter/],
    ["holes off the plate", { ...REQUEST, boltLineFromColumn: 5 * IN }, /outer edge/],
    ["holes off the beam", { ...REQUEST, beamEndGap: 2.75 * IN }, /beam's end/],
    ["a size the sheet cannot print", { ...REQUEST, plateThickness: 11 }, /plateThickness is 0\.004" away from a sixteenth of an inch/],
    ["a bolt too short", { ...REQUEST, boltLength: 0.5 * IN }, /boltLength/],
    ["a plate into the flange", { ...REQUEST, plateTopBelowBeamTop: 0.25 * IN, firstBoltBelowBeamTop: 1.75 * IN }, /flange/],
    ["a plate into the fillet", { ...REQUEST, plateTopBelowBeamTop: 0.5 * IN, firstBoltBelowBeamTop: 2 * IN }, /curve/],
    ["a side along the beam", { ...REQUEST, plateSide: [0, 1] }, /plateSide/],
    ["columns the wrong way round", { ...REQUEST, startColumn: "colB", endColumn: "colA" }, /not at bm's start/],
    ["a grade that contradicts nothing but is missing", { ...REQUEST, beamGrade: undefined }, /no grade in the model/],
    ["a member that is not there", { ...REQUEST, beam: "toString" }, /not a beam/],
  ])("%s", (_name, input, why) => expect(refused(model, input)).toMatch(why));

  const levelId = asElementId("L1"), other = (id: string, x0: number, y0: number, x1: number, y1: number): Command => ({
    type: "create_element", elementId: asElementId(id), levelId, kind: "beam", classId: "struct.beam_steel", placement: { kind: "line", start: { x: x0, y: y0 }, end: { x: x1, y: y1 } }, baseOffsetMm: TOP, values: { "struct.section": "W12X26", mark: "B2" },
  });
  it("checks secondary members in the final frame, excluding a demolished beam", () => {
    const frame = shearPlateFrame({ more: [other("b2", 0, 3000, 4000, 3000)] });
    const secondary = frame.elements.b2;
    if (secondary?.kind !== "beam") throw new Error("missing secondary beam");
    expect(refused(frame, REQUEST)).toMatch(/b2 meets bm/);
    const demolished = { ...secondary, phaseCreated: asElementId("phase-existing"), phaseDemolished: asElementId("phase-new") };
    const after = { ...frame, elements: { ...frame.elements, b2: demolished } };
    expect(beamNc1(made(after))).toEqual(beamNc1(made(model)));
  });

  it.each<[string, FrameOptions, RegExp]>([
    ["a grade that contradicts the model", { beamValues: { "struct.grade": "A572 Gr.50" } }, /A572 Gr\.50 in the model and A992/],
    ["a camber it would leave off", { beamValues: { "struct.camber": 25 } }, /struct\.camber/],
    ["a column web", { columnTurn: 90 }, /flange of colA squarely/],
    ["a skewed column", { columnTurn: 185 }, /squarely/],
    ["a column that stops below the beam's top", { height: 3500 }, /full depth/],
    ["a beam too short for two plates", { span: 500 }, /too short/],
    ["another beam on this one", { more: [other("b2", 0, 3000, 4000, 3000)] }, /b2 meets bm between its ends/],
    ["a section Mutiny has no sizes for", { beamValues: { "struct.section": "W18X36" } }, /section/],
    ["a support that is another member", { more: [{ type: "set_element_values", elementIds: [asElementId("bm")], values: { "struct.start_support": "colB" } }] }, /rests on colB/],
  ])("%s", (_name, options, why) => expect(refused(shearPlateFrame(options), REQUEST)).toMatch(why));

  it("a slope, a roll and an offset", () => {
    const placed = (placement: object) => { const bm = model.elements.bm; if (bm?.kind !== "beam") throw new Error("no beam"); return { settings: model.settings, elements: { ...model.elements, bm: { ...bm, placement: { ...bm.placement, ...placement } } } } as unknown as ModelState; };
    expect(refused(placed({ endOffsetMm: TOP + 100 }), REQUEST)).toMatch(/slopes/);
    expect(refused(placed({ rollDeg: 5 }), REQUEST)).toMatch(/rolled/);
    expect(refused(placed({ lateral: "left" }), REQUEST)).toMatch(/centered/);
    expect(refused(placed({ twist: 3 }), REQUEST)).toMatch(/twist/);
  });

  it("says how far a size is off in the model's own units", () => {
    const metric = { ...model, settings: { ...model.settings, unitSystem: "metric" } } as ModelState, input = { ...REQUEST, plateHeight: 230 };
    expect(refused(metric, input)).toMatch(/plateHeight is 230 mm, .* add up to 229 mm, 1\.4 mm apart/);
    expect(refused(model, input)).toMatch(/plateHeight is 0'-9 1\/16", .* add up to 0'-9", 0\.055" apart/);
  });

  it("lets a beam at the same column pass", () => expect(made(shearPlateFrame({ more: [other("b2", 0, 0, 4000, 0)] })).files).toHaveLength(6));
  it("uses the model's grade when it has one", () => {
    const { beamGrade: _b, columnGrade: _c, ...rest } = REQUEST;
    expect(readNc1(beamNc1(made(shearPlateFrame({ beamValues: { "struct.grade": "A992" }, columnValues: { "struct.grade": "A992" } }), rest))).grade).toBe("A992");
  });

  it("a script that did not read every beam and column", () => {
    expect(SHEAR_PLATE_FABRICATION_READ.run(model, REQUEST, { holdsAll: (k: string) => k !== "beam" } as never)).toMatchObject({ refused: expect.stringMatching(/every beam/) });
    expect(SHEAR_PLATE_FABRICATION_READ.run(model, REQUEST, { holdsAll: () => true } as never)).toMatchObject({ status: "NOT FOR FABRICATION" });
  });
});

describe("a fault in the drawing code stops the whole package", () => {
  const real = jest.requireActual<typeof Core>("../src/fabrication/core.js").runCore;
  const faulty = jest.fn<ReturnType<typeof real>, Parameters<typeof real>>();
  let make: typeof shearPlatePackage = shearPlatePackage;
  // The add-ons are loaded before a test file runs, so this needs a copy of its own around the faulty code.
  beforeAll(() => jest.isolateModules(() => {
    jest.doMock("../src/fabrication/core.js", () => ({ __esModule: true, ...jest.requireActual<typeof Core>("../src/fabrication/core.js"), runCore: faulty }));
    make = jest.requireActual<typeof Fabrication>("../src/fabrication/shear-plate").shearPlatePackage;
  }));
  type Out = ReturnType<typeof real>;
  const spoil = (change: (r: Out) => Out) => {
    faulty.mockImplementation((q) => change(real(q)));
    const r = make(model, REQUEST);
    expect(faulty).toHaveBeenCalled();
    return "problems" in r ? r.problems.join("\n") : "NOT REFUSED";
  };
  const nc1 = (piece: "beam" | "plate", change: (s: string) => string) => spoil((r) => {
    const s = r.sheets?.[piece];
    if (!r.sheets || !s || s.refused !== undefined) throw new Error("no sheets");
    const next = change(s.nc1);
    if (next === s.nc1) throw new Error("the planted error changed nothing");
    return { ...r, sheets: { ...r.sheets, [piece]: { ...s, nc1: next } } };
  });
  const swap = (s: string, a: string, b: string) => s.replace(a.padStart(12), b.padStart(12));
  it.each<[string, "beam" | "plate", (s: string) => string]>([
    ["a hole left out", "beam", (s) => s.replace(/ {2}v[^\r]*\r\nEN/, "EN")],
    ["a hole 1 mm off", "beam", (s) => swap(s, "259.08", "260.08")],
    ["holes too large", "beam", (s) => s.replaceAll("20.64", "22.23")],
    ["a hole on the flange", "beam", (s) => s.replace("  v       63.50", "  o       63.50")],
    ["a length 1 mm short", "beam", (s) => s.replaceAll("5823.46", "5822.46")],
    ["a file cut short", "beam", (s) => s.slice(0, -60)],
    ["a letter in a number", "beam", (s) => s.replace("259.08", "2x9.08")],
    ["a wrong grade", "beam", (s) => s.replace("A992", "A36")],
    ["the label gone", "beam", (s) => s.replace("  NOT FOR FABRICATION", "  JOB 1")],
    ["a wrong thickness", "plate", (s) => swap(s, "11.11", "12.70")],
    ["one plate", "plate", (s) => s.replace("A36\r\n  2", "A36\r\n  1")],
    ["one hole mirrored", "plate", (s) => s.replace("38.10       76.20", "38.10       50.80")],
    ["a slot", "plate", (s) => s.replace("20.64        0.00\r\nEN", "20.64        5.00\r\nEN")],
  ])("NC1: %s", (_name, piece, change) => expect(nc1(piece, change)).toMatch(/NC1 file/));

  const sheet = (from: string, to: string) => spoil((r) => {
    const s = r.sheets?.plate;
    if (!r.sheets || !s || s.refused !== undefined) throw new Error("no sheets");
    const before = Buffer.from(s.pdf).toString("latin1");
    if (!before.includes(from)) throw new Error("the planted error changed nothing");
    return { ...r, sheets: { ...r.sheets, plate: { ...s, pdf: Uint8Array.from(Buffer.from(before.replaceAll(from, to), "latin1")) } } };
  });
  it("PDF: the old 1 9/16 in figure, a wrong hole size and a missing label", () => {
    expect(sheet("(1 1/2\")", "(1 9/16\")")).toMatch(/Plate drawing.*dimension the holes along[^]*prints 1 9\/16", which is no distance/);
    expect(sheet("13/16", "15/16")).toMatch(/does not print "3 x/);
    expect(sheet("(NOT FOR FABRICATION)", "(FOR FABRICATION)")).toMatch(/NOT FOR FABRICATION/);
  });

  it("parts: moved holes, a missing bolt, a wrong weld, a wrong face, shared marks and thrown errors", () => {
    expect(spoil((r) => ({ ...r, parts: r.parts.map((p) => ({ ...p, holes: p.holes.map((h) => ({ ...h, world: [-h.world[0] - 1, h.world[1], h.world[2]] as const })) })) }))).toMatch(/not where the model/);
    expect(spoil((r) => ({ ...r, bolts: r.bolts.slice(1) }))).toMatch(/bolts are not/);
    expect(spoil((r) => ({ ...r, welds: r.welds.map((w) => ({ ...w, size: 6 })) }))).toMatch(/welds are not/);
    expect(spoil((r) => ({ ...r, faces: r.faces.map((f) => ({ ...f, face: "web" })) }))).toMatch(/not on the column's flange/);
    expect(spoil((r) => ({ ...r, marks: r.marks.map((q) => ({ ...q, mark: "TEMP-x" })) }))).toMatch(/mark is repeated/);
    expect(spoil((r) => ({ ...r, marks: r.marks.map((q) => ({ ...q, mark: q.mark.slice(5) })) }))).toMatch(/provisional/);
    expect(spoil((r) => ({ ...r, missingText: ["shopdwg.title"] }))).toMatch(/lack the text/);
    expect(spoil((r) => ({ ...r, lists: r.lists.replace("A325,6", "A325,5") }))).toMatch(/bolts asked for/);
    expect(spoil(() => { throw new Error("boom"); })).toMatch(/stopped: boom/);
  });
});

describe("the exported ZIP", () => {
  const scope = { kind: "elements", ids: ["bm", "colA", "colB"].map(asElementId) } as const, timeStamp = "2026-12-30T00:00:00Z", project = { id: "p", name: "P" };
  const write = (m: ModelState, options: object) => SHEAR_PLATE_FABRICATION_EXPORT_TARGET.write({ model: m, project, scope, options: options as Record<string, unknown>, timeStamp, fileName: "B1.zip" });
  it("is the same file twice, and says what it is", () => {
    const a = write(model, REQUEST), b = write(model, REQUEST);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ fileName: "NOT-FOR-FABRICATION_B1.zip", summary: expect.stringContaining("NOT FOR FABRICATION"), counts: { drawings: 2, nc1: 2, bolts: 6 } });
  });
  it("writes nothing when anything is wrong", () => {
    expect(() => write(model, { ...REQUEST, plateHeight: 1 })).toThrow(/plateHeight.*Nothing was written/);
    expect(() => write({ ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== "colB")) }, REQUEST)).toThrow(/Nothing was written/);
    expect(() => SHEAR_PLATE_FABRICATION_EXPORT_TARGET.write({ model, project, scope: { kind: "elements", ids: [asElementId("bm")] }, options: { ...REQUEST }, timeStamp })).toThrow(/two columns/);
  });
});

describe("reading a printed dimension", () => {
  it.each([["9\"", 9], ["1 9/16\"", 1.5625], ["7/16\"", 0.4375], ["19'-1 1/4\"", 229.25], ["1'-0 1/16\"", 12.0625], ["2'-0\"", 24]])("%s", (s, inches) => expect(printedMm(s, true)).toBeCloseTo(inches * IN, 9));
  it("gives nothing for other words", () => { for (const s of ["", "A36", "\"", "1/2", "9", "2 @ 3\" = 6\""]) expect(printedMm(s, true)).toBeNull(); });
  it("rejects a row that is off, short or in another order", () => {
    const at = [0, 1.5, 4.5, 7.5, 9].map((v) => v * IN);
    expect(rowPlaces(["1 1/2\"", "2 @ 3\" = 6\"", "1 1/2\""], at, true)).toBe(true);
    for (const row of [["1 9/16\"", "2 @ 3\" = 6\"", "1 7/16\""], ["1 1/2\"", "2 @ 3\" = 6\""], ["1 1/2\"", "2 @ 3\" = 6 1/16\"", "1 1/2\""], ["2 @ 3\" = 6\"", "1 1/2\"", "1 1/2\""]]) expect(rowPlaces(row, at, true)).toBe(false);
  });
});
