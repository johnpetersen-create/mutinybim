/**
 * @jest-environment node
 *
 * A Station 0 style fixture with one planted pair: when several agents build
 * one model, one thing gets built twice. Two slabs, or two parts of one
 * category, on more than 90% of the same footprint are reported once.
 */
import { ANALYTICAL_STAND_IN_KEY, MATERIAL_ID_KEY, withUpgradePolicy, type Vec2, type Wall } from "@permitzip/bim-kernel";
import { DUPLICATE_PIPE_RULE, LintEngine, NEARBY_FAMILY_RULE } from "../src";
import { footprintArea, sharedFootprintArea } from "../src/geometry/footprint-overlap";
import { config, DIFFUSER, engineFor, FT, Model, ROOF_ELEVATION } from "./fixtures";

const rule = "duplicate-footprint";

function slab(m: Model, id: string, outline: ReadonlyArray<readonly [number, number]>, levelId = "lvl-1"): void {
  withUpgradePolicy(
    () => true,
    () => m.ok({ type: "create_element", kind: "slab", elementId: id, levelId, placement: { kind: "area", outline: outline.map(([x, y]) => ({ x: x * FT, y: y * FT })) }, size: { thicknessMm: 200 } }),
  );
}

const hits = (m: Model) => engineFor(m.head).check({ config: config() }).filter((f) => f.rule === rule);

function wall(m: Model, id: string, start: Vec2, end: Vec2, levelId = "lvl-1"): void {
  withUpgradePolicy(() => true, () => m.ok({ type: "create_element", kind: "wall", elementId: id, levelId,
    placement: { kind: "line", start, end }, size: { thicknessMm: 200, heightMm: 3000 } }));
}

describe("duplicate-footprint", () => {
  it("reports a reversed wall inside a longer diagonal wall once, from either edited member", () => {
    const m = new Model();
    wall(m, "long", { x: 0, y: 0 }, { x: 4000, y: 3000 });
    wall(m, "copy", { x: 3200, y: 2400 }, { x: 800, y: 600 });
    const engine = engineFor(m.head);
    const opts = { config: config(), onlyRules: [rule] };
    const all = engine.check(opts);
    expect(all).toEqual([expect.objectContaining({ rule, severity: "warning", elementIds: ["copy", "long"] })]);
    expect(all[0]!.message).toContain("100% of the smaller footprint");
    for (const id of ["long", "copy"]) {
      expect(engine.run({ changed: [id], pairsFrom: [id], documents: [], box: null }, opts)).toEqual(all);
    }
  });

  it("excludes a wall infilling a door opening and a replacement after demolition", () => {
    const m = new Model();
    wall(m, "host", { x: 0, y: 0 }, { x: 4000, y: 0 });
    wall(m, "fill", { x: 1500, y: 0 }, { x: 2500, y: 0 });
    expect(hits(m)).toHaveLength(1);
    withUpgradePolicy(() => true, () => {
      m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "host",
        s: 2000, side: 1, size: { widthMm: 1000, heightMm: 3000 } });
      expect(hits(m)).toEqual([]);
      m.ok({ type: "delete_elements", ids: ["door"], policy: "disconnect" });
      expect(hits(m)).toHaveLength(1);
      m.ok({ type: "set_element_phases", ids: ["host"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
      expect(hits(m)).toEqual([]);
    });
  });

  it("checks matching wall construction and skips walls whose body differs from a straight prism", () => {
    const m = new Model();
    for (const id of ["a", "b"]) wall(m, id, { x: 0, y: 0 }, { x: 4000, y: 0 });
    expect(hits(m)).toHaveLength(1);
    const b = m.head.elements.b;
    if (b?.kind !== "wall" || b.placement?.kind !== "line") throw new Error("Missing line wall");
    const changes: Partial<Wall>[] = [
      { thickness: 100 }, { height: 2000 }, { wallType: "Partition" }, { constructionStageId: "later" },
      { values: { [MATERIAL_ID_KEY]: "brick" } }, { values: { [ANALYTICAL_STAND_IN_KEY]: true } },
      { placement: { ...b.placement, startOffsetMm: 100, endOffsetMm: 100 } },
      { bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 1000 }, { atMm: 4000, baseMm: 0, topMm: 3000 }] },
    ];
    for (const change of changes) {
      m.put({ ...b, ...change });
      expect(hits(m)).toEqual([]);
    }
  });

  it("ignores slight side offsets, crossings, other floors, end joins and exactly 90% overlap", () => {
    const m = new Model();
    wall(m, "a", { x: 0, y: 0 }, { x: 4000, y: 0 });
    wall(m, "offset", { x: 0, y: 5 }, { x: 4000, y: 5 });
    wall(m, "cross", { x: 0, y: 5 }, { x: 4000, y: -5 });
    wall(m, "next", { x: 4000, y: 0 }, { x: 8000, y: 0 });
    wall(m, "other", { x: 0, y: 0 }, { x: 4000, y: 0 }, "lvl-roof");
    wall(m, "limit", { x: 400, y: 0 }, { x: 4400, y: 0 });
    expect(hits(m)).toEqual([]);
  });

  it("checks either edited member while leaving unrelated pairs for the full report", () => {
    const m = new Model();
    for (const [id, x] of [["a", 0], ["b", 20], ["c", 1200], ["d", 1220]] as const) {
      m.placeDiffuser(id, { x, y: 0 });
    }
    const engine = engineFor(m.head);
    const options = { config: config(), onlyRules: [rule] };
    const full = engine.check(options);
    expect(full.map(f => f.elementIds)).toEqual([["a", "b"], ["c", "d"]]);
    for (const id of ["a", "b"]) {
      const scope = engine.scopeFor([id], engine.boxesIn(m.head, [id]), [], 10 * FT);
      expect(engine.run(scope, options)).toEqual(full);
      const edit = { ...scope, pairsFrom: [id] };
      expect(engine.run(edit, options)).toEqual([full[0]]);
      const strict = { ...options, config: config({ rule_overrides: { [rule]: { severity: "error" } } }) };
      expect(engine.run(edit, strict)).toEqual(engine.check(strict));
      expect(engine.run(edit, strict)).toEqual(full.map(f => ({ ...f, severity: "error", severityFrom: "warning", setBy: ["session"] })));
    }
  });

  it("checks an edited slab from either side without rescanning unrelated floor pairs", () => {
    const m = new Model();
    const outline = [[0, 0], [10, 0], [10, 10], [0, 10]] as const;
    slab(m, "floor-a", outline);
    slab(m, "floor-b", outline);
    m.placeDiffuser("device", { x: FT, y: FT });
    const engine = engineFor(m.head);
    const ids = ["device", "floor-a", "floor-b"];
    const scope = engine.scopeFor(ids, engine.boxesIn(m.head, ids), [], FT);
    const pairs = (pairsFrom: string[]) => engine.run({ ...scope, pairsFrom }, { config: config() })
      .filter((finding) => finding.rule === rule).map((finding) => finding.elementIds);
    expect(pairs(["device"])).toEqual([]);
    expect(pairs(["floor-a"])).toEqual([["floor-a", "floor-b"]]);
    expect(pairs(["floor-b"])).toEqual([["floor-a", "floor-b"]]);
    expect(hits(m)).toHaveLength(1);
  });

  it("locates the same duplicate from either side when the parts have different reference levels", () => {
    const m = new Model();
    m.placeRtu("a", { x: 0, y: 0 });
    m.placeRtu("b", { x: 0, y: 0 }, ROOF_ELEVATION, "lvl-1");
    const engine = engineFor(m.head);
    const all = hits(m);
    expect(all).toHaveLength(1);
    for (const id of ["a", "b"]) {
      const scope = engine.scopeFor([id], engine.boxesIn(m.head, [id]), [], FT);
      expect(engine.run({ ...scope, pairsFrom: [id] }, { config: config(), onlyRules: [rule] })).toEqual(all);
    }
  });

  it("keeps the same-phase pairs but excludes replacements built after demolition", () => {
    const m = new Model();
    m.placeDiffuser("old", { x: 0, y: 0 });
    m.placeDiffuser("new", { x: 20, y: 0 });
    const pipes = ["first", "second"].map((id, n) => m.ok({
      type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "pipe", elevationMm: 1800,
      system: { id: id + "-sys", kind: "domestic_cold_water", name: "Test " + id },
      size: { shape: "pipe", nominalMm: 25.4, material: "copper" },
      points: [{ x: 0, y: n * 50 }, { x: 2000, y: n * 50 }],
    }).find((key) => m.head.elements[key]?.kind === "run_segment")!);
    const findings = () => {
      const check = new LintEngine([DUPLICATE_PIPE_RULE, NEARBY_FAMILY_RULE]);
      check.build(m.head);
      return [...hits(m), ...check.check({ config: config() })].map(f => f.rule).sort();
    };
    expect(findings()).toEqual(["duplicate-footprint", "duplicate-run", "nearby-family"]);
    withUpgradePolicy(() => true, () => {
      m.ok({ type: "set_element_phases", ids: ["old", pipes[0]!], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    });
    expect(findings()).toEqual([]);
  });

  it("preserves overlap near a survey origin and excludes holes in either winding", () => {
    const ring = (start: number, end: number) => [[start, start], [end, start], [end, end], [start, end]]
      .map(([x, y]) => ({ x: 1e9 + x!, y: 1e9 + y! }));
    const pad = { outline: ring(0, 300), holes: [ring(50, 250).reverse()] };
    expect(footprintArea(pad)).toBe(50000);
    expect(sharedFootprintArea(pad, { outline: ring(60, 240) })).toBe(0);
    expect(sharedFootprintArea(pad, { outline: ring(0, 300).reverse() })).toBe(50000);
  });

  it("excludes an analytical copy on either side of a duplicate slab pair", () => {
    const m = new Model();
    const outline = [[0, 0], [10, 0], [10, 10], [0, 10]] as const;
    slab(m, "built", outline);
    slab(m, "copy", outline);
    expect(hits(m)).toHaveLength(1);
    withUpgradePolicy(() => true, () => {
      m.ok({ type: "set_element_values", elementIds: ["copy"], values: { [ANALYTICAL_STAND_IN_KEY]: true } });
      expect(hits(m)).toEqual([]);
      m.ok({ type: "set_element_values", elementIds: ["copy"], values: { [ANALYTICAL_STAND_IN_KEY]: null } });
      expect(hits(m)).toHaveLength(1);
    });
  });

  it("keeps the threshold strict at 90 percent of the smaller slab", () => {
    const m = new Model();
    slab(m, "a", [[0, 0], [10, 0], [10, 10], [0, 10]]);
    slab(m, "b", [[1, 0], [11, 0], [11, 10], [1, 10]]);
    expect(hits(m)).toEqual([]);
  });

  it.each([[3, 13], [11, 49]])("compares the same %d × %d ft near-threshold slab pair from either side", (width, depth) => {
    // Clipping one way gives 0.9000000000000001 or 0.9000000000000004
    // at exactly 90%. Another 0.01 mm of overlap must still trigger a warning.
    for (const extraMm of [0, 0.01]) {
      const m = new Model();
      const left = width / 10 - extraMm / FT;
      slab(m, "a", [[0, 0], [width, 0], [width, depth], [0, depth]]);
      slab(m, "b", [[left, 0], [left + width, 0], [left + width, depth], [left, depth]]);
      const engine = engineFor(m.head);
      const scope = engine.scopeFor(["a"], engine.boxesIn(m.head, ["a"]), [], FT);
      const all = hits(m);
      expect(all).toHaveLength(extraMm > 0 ? 1 : 0);
      for (const id of ["a", "b"]) {
        expect(engine.run({ ...scope, pairsFrom: [id] }, { config: config(), onlyRules: [rule] })).toEqual(all);
      }
    }
  });

  it("updates only the proximity messages when the display units change", () => {
    const m = new Model();
    m.placeDiffuser("d1", { x: 0, y: 0 });
    m.placeDiffuser("d2", { x: FT, y: 0 });
    for (const [id, y] of [["a", 0], ["b", 100]] as const) {
      m.ok({
        type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "pipe", elevationMm: 1800,
        system: { id: id + "-sys", kind: "domestic_cold_water", name: "Test " + id },
        size: { shape: "pipe", nominalMm: 25.4, material: "copper" },
        points: [{ x: 0, y }, { x: 10 * FT, y }],
      });
    }
    const engine = new LintEngine([DUPLICATE_PIPE_RULE, NEARBY_FAMILY_RULE]);
    engine.build(m.head);
    const read = () => engine.check({ config: config() });
    const us = read();
    expect(us).toMatchObject([
      { rule: "duplicate-run", message: expect.stringContaining(`overlap for 10'-0" within 0'-5 7/8"`) },
      { rule: "nearby-family", message: expect.stringContaining(`1'-0" apart`) },
    ]);
    const changed = m.ok({ type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" });
    engine.advance(m.head, changed);
    const metric = read();
    expect(metric).toMatchObject([
      { rule: "duplicate-run", message: expect.stringContaining("overlap for 3 048 mm within 150 mm") },
      { rule: "nearby-family", message: expect.stringContaining("305 mm apart") },
    ]);
    expect(metric.map((f, i) => ({ ...f, message: us[i]!.message }))).toEqual(us);
  });

  it("reports 825 mm same-family spacing for review, excluding 1 m and above", () => {
    const m = new Model();
    m.placeDiffuser("d1", { x: 0, y: 0 });
    m.placeDiffuser("d2", { x: 825, y: 0 });
    m.placeDiffuser("d3", { x: 1825, y: 0 });
    const check = new LintEngine([NEARBY_FAMILY_RULE]);
    check.build(m.head);
    expect(check.check({ config: config() }).map((f) => f.elementIds)).toEqual([["d1", "d2"]]);
    expect(hits(m)).toEqual([]);
  });

  it("requires a shared service, at most 150 mm separation and at least 100 mm overlap", () => {
    function compare(y: number, x: number, kind: "domestic_cold_water" | "domestic_hot_water" = "domestic_cold_water") {
      const m = new Model();
      withUpgradePolicy(() => true, () => {
        for (const id of ["a", "b"]) {
          m.ok({
            type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "pipe", elevationMm: 1800,
            system: { id: id + "-sys", kind: id === "a" ? "domestic_cold_water" : kind, name: "Test " + id },
            size: { shape: "pipe", nominalMm: 25.4, material: "copper" },
            points: id === "a" ? [{ x: 0, y: 0 }, { x: 2000, y: 0 }] : [{ x: 3000, y }, { x, y }],
          });
        }
      });
      const check = new LintEngine([DUPLICATE_PIPE_RULE]);
      check.build(m.head);
      return check.check({ config: config() });
    }
    expect(compare(150, 1900)).toHaveLength(1);
    expect(compare(151, 1900)).toHaveLength(0);
    expect(compare(150, 1901)).toHaveLength(0);
    expect(compare(150, 1900, "domestic_hot_water")).toHaveLength(0);
  });

  it("compares vertical pipes at world heights across levels", () => {
    const compare = (upperStart: number) => withUpgradePolicy(() => true, () => {
      const m = new Model();
      m.ok({ type: "create_level", levelId: "upper", name: "Upper", elevationMm: 3000 });
      for (const levelId of ["lvl-1", "upper"]) {
        const start = levelId === "upper" ? upperStart : 0;
        m.ok({
          type: "route_run", idPrefix: "pipe-" + levelId, levelId, domain: "pipe", elevationMm: start,
          system: { id: levelId + "-sys", kind: "domestic_cold_water", name: "Test " + levelId },
          size: { shape: "pipe", nominalMm: 25.4, material: "copper" },
          points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: start + 3000 }],
        });
      }
      const check = new LintEngine([DUPLICATE_PIPE_RULE]);
      check.build(m.head);
      return check.check({ config: config() });
    });
    expect(compare(0)).toEqual([]);
    expect(compare(-3000)).toMatchObject([{ rule: "duplicate-run", message: expect.stringContaining(`9'-10 1/8"`) }]);
  });

  it("compares generic parts within one family, including different types", () => {
    if (!DIFFUSER) throw new Error("missing test part");
    const m = new Model();
    for (const [id, familyName] of [["a", "Column"], ["b", "Column"], ["c", "Base plate"]] as const) {
      m.ok({
        type: "place_part", partId: id, typeId: `type-${id}`, levelId: "lvl-1", position: { x: 0, y: 0 },
        partType: { ...DIFFUSER.definition, category: "generic", familyName, typeName: id },
      });
    }
    expect(hits(m).map(f => f.elementIds)).toEqual([["a", "b"]]);
  });

  it("leaves the inside corner of a rotated extrusion open when checking duplicates", () => {
    const m = new Model();
    const profile: [number, number][] = [[0, 0], [1000, 0], [1000, 20], [20, 20], [20, 1000], [0, 1000]];
    const part = { type: "place_part", typeId: "bracket", levelId: "lvl-1" } as const;
    withUpgradePolicy(() => true, () => m.ok({
      ...part, partId: "a", position: { x: 0, y: 0 },
      partType: {
        category: "generic", familyName: "Bracket", typeName: "Angle", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
        geometry: [{ kind: "extrusion", profile, z: 0, height: 100 }],
        symbol: [{ kind: "polyline", points: profile, closed: true }], tagFields: ["mark"], source: { kind: "script" },
      },
    }));
    // The two boxes overlap by 94%, but the nearest material is 10 mm away.
    const opposite = { ...part, position: { x: 1030, y: 1030 }, rotationDeg: 180 };
    m.ok({ ...opposite, partId: "b" });
    expect(hits(m)).toHaveLength(0);
    m.ok({ ...opposite, partId: "c" });
    expect(hits(m).map(f => f.elementIds)).toEqual([["b", "c"]]);
  });

  it("reports two diffusers built on one spot once, naming both", () => {
    const m = new Model();
    m.placeDiffuser("d1", { x: 10 * FT, y: 10 * FT });
    m.placeDiffuser("d2", { x: 10 * FT + 20, y: 10 * FT });
    const found = hits(m);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: "warning", elementIds: ["d1", "d2"] });
    expect(found[0]?.message).toMatch(/d1 .* d2 share 9\d% of the smaller footprint\. Check for double counting\./);
  });

  it("leaves two diffusers side by side alone", () => {
    const m = new Model();
    m.placeDiffuser("d1", { x: 10 * FT, y: 10 * FT });
    m.placeDiffuser("d2", { x: 14 * FT, y: 10 * FT });
    expect(hits(m)).toEqual([]);
  });

  it("leaves a diffuser over a unit of another category alone", () => {
    const m = new Model();
    m.placeRtu("rtu-1", { x: 10 * FT, y: 10 * FT }, 0, "lvl-1");
    m.placeDiffuser("d1", { x: 10 * FT, y: 10 * FT }, 1 * FT);
    expect(hits(m)).toEqual([]);
  });

  it("reports a slab drawn twice, and a small slab lying wholly inside a bigger one at the same height", () => {
    const m = new Model();
    slab(m, "s-main", [[0, 0], [40, 0], [40, 30], [0, 30]]);
    slab(m, "s-copy", [[0, 0], [40, 0], [40, 30], [0, 30]]);
    slab(m, "s-entry", [[10, 10], [14, 10], [14, 14], [10, 14]]);
    const pairs = hits(m).map((f) => f.elementIds);
    expect(pairs).toEqual(expect.arrayContaining([["s-copy", "s-main"], ["s-entry", "s-main"], ["s-copy", "s-entry"]]));
    expect(pairs).toHaveLength(3);
  });

  it("leaves slabs that only partly overlap, or stand on different levels, alone", () => {
    const m = new Model();
    slab(m, "s-a", [[0, 0], [20, 0], [20, 20], [0, 20]]);
    slab(m, "s-b", [[15, 0], [35, 0], [35, 20], [15, 20]]);
    slab(m, "s-roof", [[0, 0], [20, 0], [20, 20], [0, 20]], "lvl-roof");
    expect(hits(m)).toEqual([]);
  });
});
