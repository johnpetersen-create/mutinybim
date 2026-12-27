/**
 * @jest-environment node
 *
 * Precast concrete sections (#1209): one catalogue outline feeds the 3D body,
 * the section cut and the takeoff, so the three can't disagree.
 *
 * Hand checks (inches; outline areas, no chamfers):
 *   12DT30  flange 144 × 4 = 576; two stems 26 deep, 5.75 → 8.25 wide:
 *           2 × 26 × (5.75 + 8.25) / 2 = 364; area = 940 in²,
 *           weight = 940 / 144 × 150 = 979.17 plf.
 *   IT32/20 web 20 × 32 = 640; two ledges 6 × 12 = 144; area = 784 in².
 *   L32/20  web 640 + one ledge 72 = 712 in².
 *   RB36/24 24 × 36 = 864 in², Ix = 24 × 36³ / 12 = 93,312 in⁴, yb = 18 in.
 */
import { buildViewScene, evaluateScheduleV2, fieldProviderRegistry, measureElement, takeoffTotals, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { buildRowSet } from "@permitzip/bim-kernel/schedules";
import { to } from "@permitzip/bim-units";
import { Log, twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { extrudeProfile, PRECAST_BEAM_BODY, PRECAST_SCHEDULE, PRECAST_SECTIONS, precastSectionById, sectionProblem, memberSectionById, profileProperties } from "../src";

const IN = 25.4;
const FT = 304.8;
const IN2_PER_M2 = 1 / (IN * IN * 1e-6);

/** Enclosed volume of a closed triangle mesh (divergence theorem), mm³; positive when its faces point out. */
function meshVolume(positions: ArrayLike<number>, indices: ArrayLike<number>): number {
  let v = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const p = (i: number) => [positions[3 * indices[t + i]!]!, positions[3 * indices[t + i]! + 1]!, positions[3 * indices[t + i]! + 2]!] as const;
    const [a, b, c] = [p(0), p(1), p(2)];
    v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return v;
}

describe("the precast catalogue is typed data with computed properties", () => {
  it("reads a designation whatever its case, spacing or times sign", () => {
    expect(precastSectionById("12DT30")?.id).toBe("12DT30");
    expect(precastSectionById(" it 32/20 ")?.id).toBe("IT32/20");
    expect(precastSectionById("pc24×36")?.id).toBe("PC24X36");
    expect(precastSectionById("12DT99")).toBeNull();
    expect(memberSectionById("W16X26")?.id).toBe("W16X26");
    expect(memberSectionById("L32/20")?.id).toBe("L32/20");
  });

  it("lists the requested families and marks every row as transcribed and unchecked", () => {
    const ids = PRECAST_SECTIONS.map((s) => s.id);
    for (const id of ["10DT24", "10DT26", "12DT30", "12DT34", "15DT34", "IT24/20", "IT28/20", "IT32/20", "IT36/24", "L32/20", "RB36/24", "SP72/8", "PC24X24", "PC24X36"]) expect(ids).toContain(id);
    for (const s of PRECAST_SECTIONS) {
      expect({ id: s.id, verified: s.verified, cited: /PCI Design Handbook, 8th Ed/.test(s.source) }).toEqual({ id: s.id, verified: false, cited: true });
    }
  });

  it("matches the hand-checked areas, weight, Ix and centroid", () => {
    const dt = precastSectionById("12DT30")!;
    expect(to(dt.area, "in2")).toBeCloseTo(940, 6);
    expect(to(dt.weight, "plf")).toBeCloseTo((940 / 144) * 150, 2);
    expect(to(dt.depth, "in")).toBe(30);
    expect(to(dt.stemSpacing!, "in")).toBe(72);
    expect(to(precastSectionById("IT32/20")!.area, "in2")).toBeCloseTo(784, 6);
    expect(to(precastSectionById("L32/20")!.area, "in2")).toBeCloseTo(712, 6);
    const rb = precastSectionById("RB36/24")!;
    expect(to(rb.area, "in2")).toBeCloseTo(864, 6);
    expect(to(rb.ix, "in4")).toBeCloseTo(93312, 3);
    expect(to(rb.yb, "in")).toBeCloseTo(18, 9);
    // A double tee's centroid sits high, in its flange's third.
    expect(to(dt.yb, "in")).toBeGreaterThan(20);
    expect(to(dt.yb, "in")).toBeLessThan(26);
  });

  it("keeps every outline counterclockwise, closed and inside its stated width and depth", () => {
    for (const s of PRECAST_SECTIONS) {
      const p = profileProperties(s.profile);
      expect(p.areaMm2).toBeGreaterThan(0);
      const xs = s.profile.map((q) => q.x);
      const ys = s.profile.map((q) => q.y);
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(to(s.width, "mm"), 6);
      expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(to(s.depth, "mm"), 6);
      if (s.member === "beam") expect(Math.max(...ys)).toBe(0);
    }
  });
});

describe("an unknown or misplaced section is refused in words listing the families", () => {
  it("names the families and their designations", () => {
    const why = sectionProblem("12DT31", "beam") ?? "";
    expect(why).toMatch(/"12DT31" isn't a section in the Structural catalogue/);
    for (const words of ["wide-flange steel section (W8X31", "precast double tees (10DT24", "inverted tees (IT24/20", "L-beams (L24/20", "rectangular beams (RB24/16", "spandrels (SP60/8"]) expect(why).toContain(words);
    expect(why).not.toContain("PC24X24");
    expect(sectionProblem("12DT30", "beam")).toBeNull();
    expect(sectionProblem("W16X26", "column")).toBeNull();
  });

  it("refuses a precast column section on a beam and a double tee on a column", () => {
    expect(sectionProblem("PC24X24", "beam")).toMatch(/"PC24X24" is a precast column section, not a beam section/);
    expect(sectionProblem("12DT30", "column")).toMatch(/precast columns \(PC18X18/);
  });
});

describe("the body extrudes the catalogue outline", () => {
  it("is a closed, outward-facing mesh whose volume is the section area times the length", () => {
    for (const id of ["12DT30", "IT32/20", "L32/20", "SP72/8"]) {
      const s = precastSectionById(id)!;
      const mesh = extrudeProfile(s.profile, { x: 0, y: 0 }, { x: 60 * FT, y: 0 }, 3000, 3000);
      if (!mesh) throw new Error(`${id}: no mesh`);
      expect(meshVolume(mesh.positionsMm, mesh.indices) / (to(s.area, "mm2") * 60 * FT)).toBeCloseTo(1, 9);
    }
  });

  it("puts an L-beam's ledge on the member's left, looking from its start", () => {
    const s = precastSectionById("L32/20")!;
    // Running +x, its left is +y: the ledge reaches 10 + 6 = 16 in. to the left, 10 in. to the right.
    const mesh = extrudeProfile(s.profile, { x: 0, y: 0 }, { x: 6000, y: 0 }, 0, 0)!;
    const ys = mesh.positionsMm.filter((_, i) => i % 3 === 1);
    expect(Math.max(...ys)).toBeCloseTo(16 * IN, 6);
    expect(Math.min(...ys)).toBeCloseTo(-10 * IN, 6);
  });
});

/** Level 1 at 0, Level 2 at 4 m: on Level 2 a 60 ft 12DT30 along x, an IT32/20 and a plain 300 × 600 beam, and a pad footing on Level 1. */
function bay(): Log {
  const m = twoLevels("precast-bay");
  m.ok({ type: "create_element", elementId: "dt1", levelId: "L2", kind: "beam", classId: "struct.beam_precast", label: "12DT30", placement: { kind: "line", start: { x: 0, y: 6 * FT }, end: { x: 60 * FT, y: 6 * FT } }, values: { "struct.section": "12DT30", mark: "DT-1" } });
  m.ok({ type: "create_element", elementId: "it1", levelId: "L2", kind: "beam", classId: "struct.beam_precast", label: "IT32/20", placement: { kind: "line", start: { x: 0, y: -10 * FT }, end: { x: 30 * FT, y: -10 * FT } }, values: { "struct.section": "IT32/20", mark: "IT-1" } });
  m.ok({ type: "create_element", elementId: "rb1", levelId: "L2", kind: "beam", placement: { kind: "line", start: { x: 0, y: -30 * FT }, end: { x: 6000, y: -30 * FT } }, size: { widthMm: 300, depthMm: 600 } });
  m.ok({ type: "create_element", elementId: "wf1", levelId: "L2", kind: "beam", classId: "struct.beam_steel", label: "W16X26", placement: { kind: "line", start: { x: 0, y: -40 * FT }, end: { x: 6000, y: -40 * FT } }, values: { "struct.section": "W16X26" } });
  m.ok({ type: "create_element", elementId: "f1", levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad", placement: { kind: "point", position: { x: 0, y: -50 * FT } }, size: { widthMm: 5 * FT, depthMm: 6 * FT }, values: { "struct.footing_thickness_mm": 24 * IN } });
  return m;
}

const volumeOf = (model: ModelState, classId: string) =>
  takeoffTotals(model.elements)
    .filter((t) => t.measure.key === "qto.volume" && t.classId === classId)
    .reduce((s, t) => s + t.value, 0);

describe("the takeoff measures the same outline (concrete volume for pricing)", () => {
  it("reports qto.volume and weight for precast, steel and plain beams and for pad footings", () => {
    const model = bay().head;
    const totals = takeoffTotals(model.elements);
    const line = (classId: string, key: string) => totals.filter((t) => t.classId === classId && t.measure.key === key).reduce((s, t) => s + t.value, 0);
    const dt = precastSectionById("12DT30")!;
    const it = precastSectionById("IT32/20")!;
    // 12DT30 × 60 ft + IT32/20 × 30 ft, m³.
    const precastM3 = to(dt.area, "m2") * 60 * FT * 1e-3 + to(it.area, "m2") * 30 * FT * 1e-3;
    expect(line("struct.beam_precast", "qto.volume")).toBeCloseTo(precastM3, 9);
    // 940 in² × 60 ft = 391.67 ft³ = 14.506 yd³ of concrete in the tee.
    expect((to(dt.area, "m2") * 60 * FT * 1e-3) / 0.764554857984).toBeCloseTo((940 / 144) * 60 / 27, 6);
    // Weight at 150 pcf: 979.17 plf × 60 ft + 784 / 144 × 150 plf × 30 ft, in kg.
    const lb = (940 / 144) * 150 * 60 + (784 / 144) * 150 * 30;
    expect(line("struct.beam_precast", "qto.mass")).toBeCloseTo(lb * 0.45359237, 3);
    // A plain beam: width × depth × length (kernel rule).
    expect(line("struct.beam", "qto.volume")).toBeCloseTo(0.3 * 0.6 * 6, 9);
    // A W16X26: AISC area 7.68 in² × 6 m, and 26 plf.
    expect(line("struct.beam_steel", "qto.volume")).toBeCloseTo(7.68 / IN2_PER_M2 * 6, 9);
    expect(line("struct.beam_steel", "qto.mass")).toBeCloseTo((26 * 4.4482216152605 / 0.3048 / 9.80665) * 6, 3);
    // A 5 × 6 ft pad footing 24 in. thick: 60 ft³.
    expect(line("struct.footing_pad", "qto.volume") / 0.028316846592).toBeCloseTo(60, 6);
    expect(volumeOf(model, "struct.footing_pad")).toBeGreaterThan(0);
  });

  it.each([3, -3])("uses true length but plumb section volume with a %i ft rise", (riseFt) => {
    const { elements } = bay().head;
    const beam = elements["dt1"];
    if (beam?.kind !== "beam" || beam.placement?.kind !== "line") throw new Error("Expected a line beam");
    const sloped = { ...beam, placement: { ...beam.placement, endOffsetMm: riseFt * FT } };
    const model = { ...elements, [beam.id]: sloped };
    const shape = PRECAST_BEAM_BODY.solids(sloped, { elements: model, floorMm: 4000 } as Parameters<typeof PRECAST_BEAM_BODY.solids>[1])?.[0]?.shape;
    if (shape?.form !== "mesh") throw new Error("Expected a tee mesh");
    const q = measureElement(model, sloped)!.values;
    const ft3 = 940 / 144 * 60;
    expect(q["qto.length"]).toBeCloseTo(Math.hypot(60, riseFt) * 0.3048, 8);
    expect(q["qto.volume"]).toBeCloseTo(meshVolume(shape.positionsMm, shape.indices) / 1e9, 8);
    expect(q["qto.volume"]).toBeCloseTo(ft3 * 0.028316846592, 8);
    expect(q["qto.mass"]).toBeCloseTo(ft3 * 150 * 0.45359237, 3);
    const plain = elements["rb1"];
    if (plain?.kind !== "beam" || plain.placement?.kind !== "line") throw new Error("Expected a rectangular beam");
    const tilted = { ...plain, placement: { ...plain.placement, endOffsetMm: riseFt * FT } };
    const rectangular = measureElement({ ...elements, [plain.id]: tilted }, tilted)!.values;
    expect(rectangular["qto.length"]).toBeCloseTo(Math.hypot(6, riseFt * 0.3048), 8);
    expect(rectangular["qto.volume"]).toBeCloseTo(0.3 * 0.6 * 6, 8);
  });

  it("moves the volume with an edit to the section", () => {
    const m = bay();
    m.ok({ type: "set_element_values", elementIds: ["dt1"], values: { "struct.section": "12DT34" } });
    const dt34 = precastSectionById("12DT34")!;
    const it = precastSectionById("IT32/20")!;
    const expected = to(dt34.area, "m2") * 60 * FT * 1e-3 + to(it.area, "m2") * 30 * FT * 1e-3;
    expect(volumeOf(m.head, "struct.beam_precast")).toBeCloseTo(expected, 9);
  });
});

describe("the precast schedule lists members that name a precast class", () => {
  it("rows each precast beam with its designation and concrete volume, and leaves the steel and plain beams out", () => {
    const model = bay().head;
    const rows = buildRowSet(model, PRECAST_SCHEDULE, { viewId: "q", revision: model.revision, registry: fieldProviderRegistry() });
    const result = evaluateScheduleV2(rows, PRECAST_SCHEDULE);
    const precast = Object.values(model.elements).filter((el) => (el as { classId?: string }).classId === "struct.beam_precast").map((el) => el.id);
    expect(precast.length).toBeGreaterThan(0);
    // struct.beam_precast has no recognition rule: an element belongs because it names the class (#1209).
    expect(result.elementIds.flat().sort()).toEqual(precast.sort());
  });
});

describe("the body is what 3D and sections read", () => {
  it("answers the class row with the extruded outline at the beam's top", () => {
    const model = bay().head;
    const el = model.elements["dt1"] as BimElement;
    const parts = PRECAST_BEAM_BODY.solids(el, { elements: model.elements, floorMm: 4000 } as Parameters<typeof PRECAST_BEAM_BODY.solids>[1]);
    const shape = parts?.[0]?.shape;
    if (shape?.form !== "mesh") throw new Error("not a mesh");
    const zs = Array.from(shape.positionsMm).filter((_, i) => i % 3 === 2);
    expect(Math.max(...zs)).toBeCloseTo(4000, 6);
    expect(Math.min(...zs)).toBeCloseTo(4000 - 30 * IN, 6);
    expect(shape.materialId).toBe("struct.precast_concrete");
  });

  it("cuts the double tee's real outline in a section across it", () => {
    const m = bay();
    const SCALE = 20;
    // A cut across the tee at x = 30 ft, looking along +x.
    m.ok({ type: "create_view", viewId: "sec", name: "Across the tee", viewType: "section", crop: { min: { x: -1000, y: 2000 }, max: { x: 5000, y: 5000 } },
      props: { scale: SCALE, cropView: true, section: { start: { x: 30 * FT, y: 6 * FT - 2000 }, end: { x: 30 * FT, y: 6 * FT + 2000 }, direction: 1, depthMm: 300 } } });
    const scene = buildViewScene(m.head, "sec").scene;
    const fills = scene.primitives.filter((p): p is Extract<typeof p, { kind: "fill" }> => p.kind === "fill" && p.grey > 0 && p.grey < 1);
    // Paper mm² × scale² = model mm².
    const area = fills.reduce((sum, f) => sum + profileProperties(f.points).areaMm2 * SCALE * SCALE, 0);
    const dt = precastSectionById("12DT30")!;
    // The poché is the tee, not its 12 ft × 30 in. bounding box (1.53 × larger).
    expect(area / to(dt.area, "mm2")).toBeCloseTo(1, 2);
  });
});
