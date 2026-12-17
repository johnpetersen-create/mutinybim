/**
 * @jest-environment node
 *
 * Field-topped double tees and a tee's own flange width. A garage's tees take
 * a site-cast topping, so they have a 2 in. flange (`12DT34+3`), and its
 * erection plan cuts some down and casts some wider than 12 ft with the stems
 * 6 ft apart. One section resolver gives 3D, plan, takeoff and the frame the
 * same tee.
 *
 * Hand checks (inches; outline areas, no chamfers):
 *   12DT34+3  stems 32 deep, 5.75 at the bottom to 5.75 + 3 × 32/30 = 8.95
 *             under the flange: 2 × 32 × 7.35 = 470.4; flange 144 × 2 = 288;
 *             area 758.4 (a pretopped 12DT34 is 576 + 2 × 30 × 7.25 = 1,011).
 *   cut to 114 in.:  228 + 470.4 = 698.4.   cast 151 in. wide: 302 + 470.4 = 772.4.
 *   Narrowest flange: 72 + 8.95 = 80.95 in.  Widest: 3 × 72 − 8.95 = 207.05 in.
 */
import { buildViewScene, measureElement, type BimElement } from "@permitzip/bim-kernel";
import { to } from "@permitzip/bim-units";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { doubleTeeOfWidth, doubleTeeWidthRange, frameOf, PRECAST_BEAM_BODY, PRECAST_SECTIONS, precastSectionById, precastSectionOf, profileProperties, STRUCT_PARAMETER_SET, type PrecastSection } from "../src";

const IN = 25.4;
const FT = 304.8;
const in2 = (s: PrecastSection) => to(s.area, "in2");

describe("field-topped double tees in the catalogue", () => {
  it("has a +2 and a +3 form of every pretopped tee, after it", () => {
    const ids = PRECAST_SECTIONS.filter((s) => s.family === "double_tee").map((s) => s.id);
    expect(ids).toEqual(["10DT24", "10DT24+2", "10DT24+3", "10DT26", "10DT26+2", "10DT26+3", "12DT30", "12DT30+2", "12DT30+3", "12DT34", "12DT34+2", "12DT34+3", "15DT34", "15DT34+2", "15DT34+3"]);
    // The struct.section list offers them too.
    const choices = STRUCT_PARAMETER_SET.parameters.find((p) => p.key === "struct.section")?.choices ?? [];
    expect(choices).toContain("12DT34+3");
  });

  it("is the same form with a 2 in. flange, its stems carried up to it, and the topping noted but not drawn", () => {
    const ft = precastSectionById("12dt34+3")!;
    expect(ft.id).toBe("12DT34+3");
    expect(to(ft.depth, "in")).toBe(34);
    expect(to(ft.width, "in")).toBe(144);
    expect(to(ft.flangeThickness!, "in")).toBe(2);
    expect(to(ft.stemSpacing!, "in")).toBe(72);
    expect(to(ft.stemWidthTop!, "in")).toBeCloseTo(8.95, 9);
    expect(to(ft.toppingThickness!, "in")).toBeCloseTo(3, 9);
    expect(in2(ft)).toBeCloseTo(758.4, 6);
    expect(in2(precastSectionById("12DT34")!)).toBeCloseTo(1011, 6);
    // +2 and +3 are the same precast piece: the topping is a floor of its own.
    expect(in2(precastSectionById("12DT34+2")!)).toBeCloseTo(758.4, 6);
    expect(precastSectionById("12DT34")!.toppingThickness).toBeUndefined();
  });
});

describe("a double tee's flange width", () => {
  const tee = precastSectionById("12DT34+3")!;

  it("cuts the flange down or casts it wider with the stems where they were", () => {
    const cut = doubleTeeOfWidth(tee, 114 * IN) as PrecastSection;
    const wide = doubleTeeOfWidth(tee, 151 * IN) as PrecastSection;
    expect(in2(cut)).toBeCloseTo(698.4, 6);
    expect(in2(wide)).toBeCloseTo(772.4, 6);
    for (const [s, w] of [[cut, 114], [wide, 151]] as const) {
      expect(s.id).toBe("12DT34+3");
      expect(to(s.width, "in")).toBeCloseTo(w, 9);
      const xs = s.profile.map((p) => p.x);
      expect((Math.max(...xs) - Math.min(...xs)) / IN).toBeCloseTo(w, 6);
      expect(profileProperties(s.profile).areaMm2).toBeCloseTo(to(s.area, "mm2"), 3);
      // The stems: the four bottom corners don't move.
      const bottoms = (q: PrecastSection) => q.profile.filter((p) => Math.abs(p.y + 34 * IN) < 1e-6).map((p) => Math.round(p.x)).sort((a, b) => a - b);
      expect(bottoms(s)).toEqual(bottoms(tee));
    }
    // Its own width is the catalogue row itself.
    expect(doubleTeeOfWidth(tee, 144 * IN)).toBe(tee);
  });

  it("resolves nearby widths independently, including a cut just under nominal", () => {
    for (const width of [2895.6, 2895.601, 3657.2, 2895.6]) {
      const cut = doubleTeeOfWidth(tee, width) as PrecastSection;
      expect(to(cut.width, "mm")).toBeCloseTo(width, 9);
      expect(in2(cut)).toBeCloseTo(470.4 + 2 * width / IN, 8);
    }
  });

  it("refuses a flange that misses its stems or overhangs more than the space between them, and a section that isn't a tee", () => {
    const range = doubleTeeWidthRange(tee)!;
    expect(range.minMm / IN).toBeCloseTo(80.95, 9);
    expect(range.maxMm / IN).toBeCloseTo(207.05, 9);
    expect(doubleTeeOfWidth(tee, 72 * IN)).toContain(`12DT34+3's flange can't be narrower than its stems' outer faces. Use at least 6'-9".`);
    expect(doubleTeeOfWidth(tee, 20 * FT)).toContain(`can't overhang its stems by more than the space between them. Use at most 17'-3".`);
    expect(doubleTeeOfWidth(tee, 72 * IN, "metric")).toContain("Use at least 2 057 mm.");
    expect(doubleTeeOfWidth(tee, 20 * FT, "metric")).toContain("Use at most 5 259 mm.");
    for (const choice of [81 * IN, 207 * IN, 2057, 5259]) expect(doubleTeeOfWidth(tee, choice)).toMatchObject({ family: "double_tee" });
    expect(doubleTeeOfWidth(precastSectionById("IT32/20")!, 1000)).toMatch(/IT32\/20 isn't a double tee/);
    expect(doubleTeeOfWidth(tee, range.minMm - 0.01)).toMatch(/narrower/);
    expect(doubleTeeOfWidth(tee, range.maxMm + 0.01)).toMatch(/overhang/);
    const flush = doubleTeeOfWidth(tee, range.minMm) as PrecastSection;
    expect(flush.profile).toHaveLength(10);
    expect(in2(flush)).toBeCloseTo(470.4 + 2 * 80.95, 8);
  });
});

describe("a member with struct.flange_width is that tee everywhere", () => {
  function deck() {
    const m = twoLevels("field-topped");
    const tee = (id: string, y: number, extra: Record<string, number> = {}) =>
      m.ok({ type: "create_element", elementId: id, levelId: "L2", kind: "beam", classId: "struct.beam_precast", label: "12DT34+3", placement: { kind: "line", start: { x: 0, y }, end: { x: 60 * FT, y } }, baseOffsetMm: -3 * IN, values: { "struct.section": "12DT34+3", ...extra } });
    tee("full", 6 * FT);
    tee("cut", 16.75 * FT, { "struct.flange_width": 114 * IN });
    // A width no tee can have (stored some other way than the kit) reads as the catalogue tee.
    tee("bad", 40 * FT, { "struct.flange_width": 10 * IN });
    return m.head;
  }

  it("draws, measures and analyses the cut tee at its width", () => {
    const model = deck();
    const el = (id: string) => model.elements[id] as BimElement;
    expect(to(precastSectionOf(model.elements, el("cut"))!.width, "in")).toBeCloseTo(114, 9);
    expect(to(precastSectionOf(model.elements, el("bad"))!.width, "in")).toBe(144);
    // Takeoff: area × 60 ft.
    const vol = (id: string) => measureElement(model.elements, el(id))!.values["qto.volume"]!;
    expect(vol("cut") / (60 * FT * 1e-3)).toBeCloseTo(698.4 * IN * IN * 1e-6, 9);
    expect(vol("full") / (60 * FT * 1e-3)).toBeCloseTo(758.4 * IN * IN * 1e-6, 9);
    // 3D: the mesh spans the cut flange.
    const shape = PRECAST_BEAM_BODY.solids(el("cut"), { elements: model.elements, floorMm: 4000 } as Parameters<typeof PRECAST_BEAM_BODY.solids>[1])?.[0]?.shape;
    if (shape?.form !== "mesh") throw new Error("Expected a tee mesh");
    const ys = Array.from(shape.positionsMm).filter((_, i) => i % 3 === 1);
    expect((Math.max(...ys) - Math.min(...ys)) / IN).toBeCloseTo(114, 6);
    // The frame reads the same section.
    const frame = frameOf(model);
    const cutBeam = frame.beams.find((b) => b.id === "cut");
    expect(cutBeam?.section && "width" in cutBeam.section ? to(cutBeam.section.width, "in") : null).toBeCloseTo(114, 9);
  });

  it("outlines the cut flange in plan", () => {
    const m = twoLevels("field-topped-plan");
    m.ok({ type: "create_element", elementId: "cut", levelId: "L2", kind: "beam", classId: "struct.beam_precast", label: "12DT34+3", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 60 * FT, y: 0 } }, values: { "struct.section": "12DT34+3", "struct.flange_width": 114 * IN } });
    m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: -2000, y: -3000 }, max: { x: 20000, y: 3000 } }, props: { level: "Level 2", scale: 48, discipline: "structure", detailLevel: "fine" } });
    const scene = buildViewScene(m.head, "plan").scene;
    const solid = scene.primitives.filter((p): p is Extract<typeof p, { kind: "line" }> => p.kind === "line" && !(p.dash?.length ?? 0));
    const ys = solid.flatMap((p) => [p.a.y, p.b.y]);
    // Paper mm at 1:48: the outline's two long edges are 114 in. apart.
    expect(((Math.max(...ys) - Math.min(...ys)) * 48) / IN).toBeCloseTo(114, 0);
  });
});
