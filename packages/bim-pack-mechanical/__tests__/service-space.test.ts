/**
 * @jest-environment node
 *
 * An air handler slid between roof trusses fits, and no check said that nobody
 * can reach it: it states no service clearance, so `clearance-intrusion` had
 * nothing to test, and a ceiling through a stated one went unreported because
 * ceilings are not solids. `equipment-service-space` reports both.
 */
import { DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, lintEdit, type Finding, type LinkedModelIndex } from "@permitzip/bim-lint";
import { EQUIPMENT_SERVICE_SPACE_RULE_ID as RULE, serviceSpaceRule } from "../src/lint/service-space";

const FT = 304.8;
const IN = 25.4;
type P3 = readonly [xFt: number, yFt: number, zFt: number];

class Site {
  model: ModelState = { modelId: "svc", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  private n = 0;
  constructor() {
    this.do({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  }
  do(command: Command): this {
    const d = withUpgradePolicy(() => true, () => planCommit(this.model, [], { idempotencyKey: `svc-${++this.n}`, baseRevision: this.model.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command }, () => "2026-12-24T00:00:00.000Z"));
    if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
    this.model = d.model;
    return this;
  }
  /** A box standing at `at`: the middle of its underside. */
  part(id: string, at: P3, sizeFt: P3, over: { category?: PartTypeDefinition["category"]; clearances?: PartTypeDefinition["clearances"]; rotationDeg?: number; rodsFt?: number } = {}): this {
    const size: [number, number, number] = [sizeFt[0] * FT, sizeFt[1] * FT, sizeFt[2] * FT];
    return this.do({
      type: "place_part", partId: id, typeId: `type-${id}`, levelId: "L1", position: { x: at[0] * FT, y: at[1] * FT }, offsetMm: at[2] * FT, mark: id, rotationDeg: over.rotationDeg ?? 0,
      partType: {
        familyName: id, typeName: "Test", category: over.category ?? "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
        geometry: [
          { kind: "box", center: [0, 0, size[2] / 2], size },
          ...(over.rodsFt ? [{ kind: "box" as const, center: [0, 0, size[2] + (over.rodsFt * FT) / 2] as [number, number, number], size: [10, 10, over.rodsFt * FT] as [number, number, number], support: true }] : []),
        ], symbol: [{ kind: "rect", center: [0, 0], size: [size[0], size[1]] }],
        ...(over.clearances ? { clearances: over.clearances } : {}), source: { kind: "builtin", libraryVersion: "test" },
      },
    });
  }
  /** An 18 in. wide, 4 ft long air handler along x. */
  unit(at: P3, over: Parameters<Site["part"]>[3] = {}): this {
    return this.part("AHU-1", at, [4, 1.5, 1.5], { category: "mechanical_equipment", ...over });
  }
  /** Joists along x, 24 in. apart, either side of y = 0. */
  joists(zFt = 9): this {
    return [-3, -1, 1, 3].reduce<Site>((s, y) => s.part(`J${y}`, [0, y, zFt], [28, 1.5 / 12, 2]), this) as this;
  }
  ceiling(heightFt: number, over: { material?: string; grid?: boolean; hole?: readonly [number, number, number, number]; form?: "flat" | "soffit" | "open_to_structure" } = {}): this {
    const ring = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x = 0, y = 0]) => ({ x: x * FT, y: y * FT }));
    return this.do({
      type: "create_ceiling",
      ceilings: [{
        ceilingId: "clg", levelId: "L1", form: over.form ?? "flat", heightMm: heightFt * FT, outline: ring(-14, -6, 14, 6),
        ...(over.hole ? { holes: [ring(...over.hole)] } : {}), ...(over.grid ? { grid: { spacingXMm: 24 * IN, spacingYMm: 24 * IN } } : {}),
      }],
    });
  }
}

const check = (m: ModelState, params: Record<string, number> = {}, linked: readonly LinkedModelIndex[] = []): Finding[] => {
  const engine = new LintEngine([serviceSpaceRule]);
  engine.build(m, [...linked]);
  return engine.check({ config: { ...DEFAULT_LINT_CONFIG, include_linked: linked.length > 0, rule_overrides: { [RULE]: { params } } } });
};
const below = (depthFt: number): PartTypeDefinition["clearances"] => [{ id: "service", name: "Filter access", purpose: "service_access", face: "bottom", depth: depthFt * FT }];

describe("equipment that states no service side", () => {
  it("reports an air handler between joists, and names the unit and what is in the way", () => {
    const found = check(new Site().joists().unit([0, 0, 9.2]).model);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ rule: RULE, severity: "warning", elementIds: ["AHU-1"], at: { level: "Level 1" } });
    expect(found[0]?.dependencyIds).toEqual(expect.arrayContaining(["J-1", "J1"]));
    expect(found[0]?.message).toMatch(/^AHU-1 has no clear 2'-6" x 2'-6" service space beside or below it: .*J1 \(/);
    expect(found[0]?.fix?.hint).toContain("service_access");
  });

  it("is clear with one side open: a unit under the joists, or against walls on three sides", () => {
    expect(check(new Site().joists().unit([0, 0, 7]).model)).toEqual([]);
    const closet = new Site().unit([0, 0, 0]).part("W1", [0, 1, 0], [6, 0.4, 8]).part("W2", [-2.3, 0, 0], [0.4, 6, 8]).part("W3", [2.3, 0, 0], [0.4, 6, 8]);
    expect(check(closet.model)).toEqual([]);
    // Close the last side 24 in. off, and there is nowhere to work.
    expect(check(closet.part("W4", [0, -2.95, 0], [6, 0.4, 8]).model)).toHaveLength(1);
  });

  it("measures from the housing, not from the rods it hangs on", () => {
    // Walls 3 ft high shut in the housing. The air round the rods above them is no place to work on it.
    const pit = new Site().unit([0, 0, 0], { rodsFt: 6 });
    pit.part("W1", [0, 1, 0], [6, 0.4, 3]).part("W2", [-2.3, 0, 0], [0.4, 6, 3]).part("W3", [2.3, 0, 0], [0.4, 6, 3]).part("W4", [0, -1, 0], [6, 0.4, 3]);
    expect(check(pit.model)).toHaveLength(1);
  });

  it("slides along a long face past a post, and turns with the unit", () => {
    const shut = (rotationDeg: number) => {
      const turn = (x: number, y: number): readonly [number, number] => (rotationDeg ? [-y, x] : [x, y]);
      const s = new Site().unit([0, 0, 0], { rotationDeg });
      const wall = (id: string, x: number, y: number, lx: number, ly: number) => {
        const [px, py] = turn(x, y);
        s.part(id, [px, py, 0], rotationDeg ? [ly, lx, 8] : [lx, ly, 8]);
      };
      wall("W1", 0, 1, 6, 0.4);
      wall("W2", -2.3, 0, 0.4, 6);
      wall("W3", 2.3, 0, 0.4, 6);
      wall("POST", 0.9, -2, 0.4, 0.4);
      return s;
    };
    for (const deg of [0, 90]) expect(check(shut(deg).model)).toEqual([]);
  });

  it("asks for headroom: a gap in a truss's webs counts only where a person fits, and a unit high on a wall is reached from lower down", () => {
    // Chords only: 20 in. between them, then 40 in.
    const chords = (gapFt: number) => [-3, -1, 1, 3].reduce<Site>((s, y) => s.part(`B${y}`, [0, y, 8.7], [28, 1.5 / 12, 0.3]).part(`T${y}`, [0, y, 9 + gapFt], [28, 1.5 / 12, 0.3]), new Site()).unit([0, 0, 9]);
    expect(check(chords(20 / 12).model)).toHaveLength(1);
    expect(check(chords(40 / 12).model)).toEqual([]);
    // 6 in. under a closed ceiling, on a wall, with a shelf 24 in. under it: only the front, level with the unit's top, is open.
    const high = new Site().ceiling(8, { form: "soffit" }).unit([0, 0, 6]).part("WALL", [0, 1, 0], [28, 0.4, 8]).part("SHELF", [0, 0.2, 3.5], [6, 1.2, 0.5]);
    expect(check(high.model)).toEqual([]);
  });

  it("counts an overhead deck over the only free side, but allows clear headroom and a supporting floor", () => {
    const deck = (topFt: number) => {
      const s = new Site().unit([0, 0, 0]).part("W1", [0, 1, 0], [6, 0.4, 8]).part("W2", [-2.3, 0, 0], [0.4, 6, 8]).part("W3", [2.3, 0, 0], [0.4, 6, 8]);
      const outline = [{ x: -1000, y: -1200 }, { x: 1000, y: -1200 }, { x: 1000, y: 1000 }, { x: -1000, y: 1000 }];
      s.do({ type: "create_element", elementId: "deck", levelId: "L1", kind: "slab", placement: { kind: "area", outline }, size: { thicknessMm: 6 * IN } });
      return s.do({ type: "set_element_placement", elementId: "deck", placement: { kind: "area", levelId: "L1", outline, offsetMm: topFt * FT, vertical: "top" } }).model;
    };
    const low = deck(2.5); // 24 in. clear below the 6 in. slab.
    expect(check(low)[0]?.dependencyIds).toContain("deck");
    expect(check(deck(3))).toEqual([]); // 30 in. clear.
    expect(check(deck(0))).toEqual([]);
  });

  it("includes linked decks in headroom checks", () => {
    const unit = new Site().unit([0, 0, 0]).model;
    const linked = (bottom: number): LinkedModelIndex => ({
      modelId: "str", label: "Structure", discipline: "structure", storeys: [], elements: [
        { globalId: "deck", name: "Mezzanine", ifcClass: "IfcSlab", kind: "slab", storey: null, box: [-2000, -2000, bottom, 2000, 2000, bottom + 6 * IN] },
      ],
    });
    expect(check(unit, {}, [linked(24 * IN)])[0]?.message).toContain("Mezzanine (linked)");
    expect(check(unit, {}, [linked(30 * IN)])).toEqual([]);
    expect(check(unit, {}, [linked(-6 * IN)])).toEqual([]);
  });

  it("never looks for room under the floor", () => {
    const low = new Site().unit([0, 0, 0]).part("SLAB-OVER", [0, 0, 2], [28, 12, 0.5]);
    expect(check(low.model)).toHaveLength(1);
  });

  it("counts a linked truss as in the way, but not a linked copy of the unit", () => {
    const box = (id: string, y0: number, y1: number, kind: "structure" | "mep") => ({ globalId: id, name: id, ifcClass: "IfcMember", kind: kind === "mep" ? "mep" as const : "beam" as const, storey: null, box: [-14 * FT, y0 * FT, 9 * FT, 14 * FT, y1 * FT, 11 * FT] as const });
    const link = (elements: LinkedModelIndex["elements"]): LinkedModelIndex => ({ modelId: "str", label: "Structure", discipline: "structure", storeys: [], elements });
    const unit = new Site().unit([0, 0, 9.2]).model;
    const [found] = check(unit, {}, [link([box("T-L", -1.1, -0.9, "structure"), box("T-R", 0.9, 1.1, "structure")])]);
    expect(found?.elementIds).toEqual(["AHU-1"]);
    expect(found?.message).toContain("(linked)");
    expect(check(unit, {}, [link([box("COPY", -0.75, 0.75, "mep")])])).toEqual([]);
  });

  it("takes the firm's own sizes", () => {
    const aisle = new Site().joists().unit([0, 0, 9.2]);
    expect(check(aisle.model, { width_in: 18, depth_in: 24, height_in: 18 })).toEqual([]);
  });

  it("reads a closed ceiling right under the unit as in the way, and lift-out tile as clear", () => {
    const above = (tile: boolean) => new Site().part("DUCT-L", [0, 1.2, 9], [8, 0.8, 2]).part("DUCT-R", [0, -1.2, 9], [8, 0.8, 2]).part("END-A", [2.6, 0, 9], [0.8, 4, 2]).part("END-B", [-2.6, 0, 9], [0.8, 4, 2])
      .unit([0, 0, 9]).ceiling(8.5, tile ? { grid: true } : { form: "soffit" });
    const [found] = check(above(false).model);
    expect(found?.dependencyIds).toContain("clg");
    expect(check(above(true).model)).toEqual([]);
  });

  it("leaves other categories alone", () => {
    expect(check(new Site().joists().unit([0, 0, 9.2], { category: "generic" }).model)).toEqual([]);
  });

  it("clears and comes back as the thing in the way moves", () => {
    const before = new Site().unit([0, 0, 0]).part("W1", [0, 1, 0], [6, 0.4, 8]).part("W2", [-2.3, 0, 0], [0.4, 6, 8]).part("W3", [2.3, 0, 0], [0.4, 6, 8]);
    const open = before.model;
    const shut = before.part("W4", [0, -2.95, 0], [6, 0.4, 8]).model;
    const edit = (from: ModelState, to: ModelState) => lintEdit(new LintEngine([serviceSpaceRule]), { before: from, after: to, changedIds: ["W4", "type-W4"], options: { config: DEFAULT_LINT_CONFIG }, budgetMs: 60_000 });
    expect(edit(open, shut).new.map((f) => f.rule)).toEqual([RULE]);
    expect(edit(shut, open).resolved).toHaveLength(1);
  });
});

describe("equipment that states its service access", () => {
  it("reports a closed ceiling through it, and names the unit and the ceiling", () => {
    const found = check(new Site().joists().unit([0, 0, 9.2], { clearances: below(3) }).ceiling(8.5, { form: "soffit" }).model);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ rule: RULE, severity: "warning", elementIds: ["AHU-1", "clg"], subject: "service" });
    expect(found[0]?.message).toMatch(/clg cuts through AHU-1's filter access, and it doesn't lift out$/);
  });

  it("is clear with lift-out tile, an access opening, a ceiling below the space or one open to structure", () => {
    const with_ = (height: number, over: Parameters<Site["ceiling"]>[1]) => check(new Site().joists().unit([0, 0, 9.2], { clearances: below(3) }).ceiling(height, over).model);
    expect(with_(8.5, { grid: true })).toEqual([]);
    expect(with_(8.5, { form: "soffit", hole: [-1, -0.6, 1, 0.6] })).toEqual([]);
    expect(with_(6, { form: "soffit" })).toEqual([]);
    expect(with_(8.5, { form: "open_to_structure" })).toEqual([]);
  });

  it("finds a narrow soffit between sample points and leaves a soffit outside the space alone", () => {
    const withStrip = (x: number) => {
      const site = new Site().unit([0, 0, 9.2], { clearances: below(3) });
      const outline = [{ x, y: -600 }, { x: x + 75, y: -600 }, { x: x + 75, y: 600 }, { x, y: 600 }];
      return check(site.do({ type: "create_ceiling", ceilings: [{ ceilingId: "strip", levelId: "L1", form: "soffit", heightMm: 8 * FT, outline }] }).model);
    };
    expect(withStrip(30)[0]?.elementIds).toEqual(["AHU-1", "strip"]);
    expect(withStrip(700)).toEqual([]);
  });

  it("falls back to looking for a clear side when the zone is switched off on this unit", () => {
    const s = new Site().joists().unit([0, 0, 9.2], { clearances: below(3) });
    expect(check(s.model)).toEqual([]);
    expect(check(s.do({ type: "set_part_clearances", id: "AHU-1", scope: "instance", overrides: { service: { off: true } } }).model)).toHaveLength(1);
  });
});
