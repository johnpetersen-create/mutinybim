// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_SETTINGS, commandSchema, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine, readLintConfig } from "@permitzip/bim-lint";
import { ARCHITECTURE_PACK, ROOF_KIND } from "../src";

const rule = "architecture.continuous_surface_split";
const packs = PackSet.create([ARCHITECTURE_PACK]);
const level: Command = { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 1200 };
const gypsum = { "material.layer_set": "architecture.int_partition_gypsum" };
const metal = { "material.layer_set": "architecture.roof_standing_seam_r30" };
const east = { ...metal, "architecture.slope_direction_deg": 0, "architecture.slope_rise": 0.25 };
const west = { ...east, "architecture.slope_direction_deg": 180 };
type Create = Extract<Command, { type: "create_element" }>;

function model(...commands: Command[]): ModelState {
  const initial: ModelState = { modelId: "splits", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withPackSet(packs, () => withUpgradePolicy(() => true, () => [level, ...commands].reduce((state, command) => {
    const result = executeCommand(state, command);
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  }, initial)));
}

function check(state: ModelState, options: Partial<Parameters<LintEngine["check"]>[0]> = {}) {
  return withPackSet(packs, () => {
    const engine = new LintEngine();
    engine.build(state);
    return engine.check({ config: DEFAULT_LINT_CONFIG, ...options }).filter(f => f.rule === rule);
  });
}

const wall = (elementId: string, from: number, to: number, changes: Partial<Create> = {}): Create => ({
  type: "create_element", kind: "wall", elementId, levelId: "L1", values: gypsum,
  placement: { kind: "line", start: { x: from, y: 0 }, end: { x: to, y: 0 } },
  size: { thicknessMm: 124, heightMm: 2800 }, ...changes,
});
const roof = (elementId: string, x: number, y = 0, changes: Partial<Create> = {}): Create => ({
  type: "create_element", kind: ROOF_KIND, elementId, levelId: "L1", values: metal,
  placement: { kind: "area", outline: [{ x, y }, { x: x + 3000, y }, { x: x + 3000, y: y + 2000 }, { x, y: y + 2000 }] },
  size: { thicknessMm: 361 }, ...changes,
});

describe("continuous surface split advisory", () => {
  it("asks once on a shed roof split across its slope, using each part's own low edge", () => {
    // At x = 3000 the first underside is 1200 + 3000 × 0.25 = 1950 mm.
    const a = roof("a", 0, 0, { values: east });
    const b = roof("b", 3000, 0, { values: { ...east, "architecture.base_offset_mm": 750 } });
    const state = model(b, a);
    const before = JSON.stringify(state);
    const findings = check(state);
    expect(findings).toHaveLength(1);
    const hit = findings[0]!;
    expect(hit).toMatchObject({
      severity: "info", elementIds: ["a", "b"], at: { level: "Level 1" },
      message: "These roof elements form one continuous surface with matching slope, orientation and assembly. Was the split intentional?",
    });
    expect(hit.fix).toBeUndefined();
    expect(hit.at.x_ft * 304.8).toBeCloseTo(3000, 1);
    expect(hit.at.y_ft * 304.8).toBeCloseTo(1000, 1);
    expect(hit.at.z_ft * 304.8).toBeCloseTo(1950 + 361, 1);
    expect(check(model(a, b), { onlyRules: [rule], config: readLintConfig({ ruleset: "coordination" }) })).toEqual(findings);
    expect(check(state, { ids: ["b"] })).toEqual(findings);
    expect(check(state, { ids: ["unknown"] })).toEqual([]);
    expect(check(state, { accepted: new Set([hit.id]) })).toEqual([]);
    expect(check(state, { config: readLintConfig({ disabled_rules: [rule] }) })).toEqual([]);
    expect(JSON.stringify(state)).toBe(before);
  });

  it("reports only the shared segment, including exactly 300 mm of flat roof", () => {
    const state = model(roof("a", 0), roof("b", 3000, 1700));
    const hits = check(state);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.at.y_ft * 304.8).toBeCloseTo(1850, 1);
    const config = readLintConfig({ rule_overrides: { [rule]: { params: { min_seam_mm: 301 } } } });
    expect(check(state, { config })).toEqual([]);
    expect(check(state, { partial: true })).toEqual([]);
  });

  it("keeps the exact minimum seam after translation but rejects one grid step less", () => {
    // 2048.006 - 1748.006 is exactly 300 mm on the model grid.
    const a = roof("a", 0, 48.006);
    expect(check(model(a, roof("b", 3000, 1748.006)))).toHaveLength(1);
    expect(check(model(a, roof("b", 3000, 1748.007)))).toEqual([]);
  });

  it("leaves roofs that fall in slope zones unchecked", () => {
    // Two planes fall to one valley. Their matching outer edges are not one continuous plane.
    const zoned = (id: string, x: number) => roof(id, x, 0, { values: { ...metal, ...Object.fromEntries([[0, 270], [1000, 90]].map(([y = 0, directionDeg], i) =>
      [`architecture.slope_zone_${i + 1}`, JSON.stringify({ outline: [[x, y], [x + 3000, y], [x + 3000, y + 1000], [x, y + 1000]], rise: 0.02, directionDeg })])) } });
    const state = model(zoned("a", 0), zoned("b", 3000));
    expect(state.elements.a).toMatchObject({ zones: [{ rise: 0.02 }, { rise: 0.02 }] });
    expect(check(state)).toEqual([]);
  });

  it("keeps a verified interior opening but does not infer a seam through an ambiguous cut", () => {
    const state = model(roof("a", 0), roof("b", 3000));
    const opening = [{ x: 2000, y: 500 }, { x: 2500, y: 500 }, { x: 2500, y: 1500 }, { x: 2000, y: 1500 }];
    const withCuts = (holes: unknown) => {
      const a = { ...state.elements.a! };
      Object.assign(a, { holes });
      return check({ ...state, elements: { ...state.elements, a } });
    };
    expect(withCuts([opening])).toHaveLength(1);
    expect(withCuts([opening.map(p => ({ ...p, x: p.x + 500 }))])).toEqual([]);
    expect(withCuts([opening, opening])).toEqual([]);
    expect(withCuts(null)).toEqual([]);
  });

  it("uses the same 64-corner bound for an interior roof opening as for the outer ring", () => {
    const state = model(roof("a", 0), roof("b", 3000));
    const withBore = (count: number) => {
      const hole = Array.from({ length: count }, (_, i) => {
        const angle = 2 * Math.PI * i / count;
        return { x: 1500 + 100 * Math.cos(angle), y: 1000 + 100 * Math.sin(angle) };
      });
      const a = { ...state.elements.a!, holes: [hole] };
      return check({ ...state, elements: { ...state.elements, a } });
    };
    expect(withBore(64)).toHaveLength(1);
    expect(withBore(65)).toEqual([]);
  });

  it("distinguishes two resolved build-ups of equal thickness", () => {
    const entry = { type: "material_layer_set", id: "project.deck", name: "Concrete deck",
      layers: [{ materialId: "architecture.concrete_slab", thicknessMm: 361 }] };
    const deck = (id: string, x: number) => roof(id, x, 0, { values: { "material.layer_set": entry.id } });
    const save = commandSchema.parse({ type: "save_catalog_entry", entry });
    expect(check(model(save, deck("a", 0), deck("b", 3000)))).toHaveLength(1);
    expect(check(model(save, roof("a", 0), deck("b", 3000)))).toEqual([]);
  });

  it.each([
    ["gap", roof("b", 3001)],
    ["overlap", roof("b", 2999)],
    ["corner", roof("b", 3000, 2000)],
    ["short seam", roof("b", 3000, 1701)],
    ["vertical step", roof("b", 3000, 0, { values: { ...metal, "architecture.base_offset_mm": 1 } })],
    ["different thickness", roof("b", 3000, 0, { size: { thicknessMm: 360 } })],
    ["missing assembly", roof("b", 3000, 0, { values: {} })],
    ["unrecognized form", roof("b", 3000, 0, { values: { ...metal, "architecture.roof_form": "unknown" } })],
    ["unreadable slope", roof("b", 3000, 0, { values: { ...metal, "architecture.slope_rise": "unknown" } })],
    ["marked joint", roof("b", 3000, 0, { values: { ...metal, "project.expansion_joint": true } })],
  ] as const)("skips a roof %s", (_, other) => {
    expect(check(model(roof("a", 0), other))).toEqual([]);
  });

  it("ignores ridges, valleys, parallel planes and the facets of a single element", () => {
    for (const [left, right] of [[east, west], [west, east], [east, east]] as const) {
      expect(check(model(roof("a", 0, 0, { values: left }), roof("b", 3000, 0, { values: right })))).toEqual([]);
    }
    expect(check(model(roof("a", 0, 0, { values: { ...east, "architecture.roof_form": "gable" } })))).toEqual([]);
    // Both undersides meet at x = 3000, but the second roof climbs twice as fast.
    const steeper = { ...east, "architecture.base_offset_mm": 750, "architecture.slope_rise": 0.5 };
    expect(check(model(roof("a", 0, 0, { values: east }), roof("b", 3000, 0, { values: steeper })))).toEqual([]);
  });

  const first = wall("z", 0, 3000);
  const second = wall("a", 3000, 6000);
  it("skips a joint marker even when both walls inherit it from the same type", () => {
    const typeId = "wall-type";
    const walls = [first, second].map(w => ({ ...w, typeId, values: {} }));
    const type = { type: "create_element_type", typeId, name: "Partition", forKinds: ["wall"], values: gypsum } satisfies Command;
    expect(check(model(type, ...walls))).toHaveLength(1);
    expect(check(model({ ...type, values: { ...gypsum, "project.joint": true } }, ...walls))).toEqual([]);
  });
  it("finds the same wall pair from either side and keeps a distant pair out of scope", () => {
    const state = model(first, second, wall("c", 20000, 23000), wall("d", 23000, 26000));
    const config = readLintConfig({ ruleset: "issue" });
    expect(check(state, { config })).toHaveLength(2);
    const near = check(state, { ids: ["a"] });
    expect(near).toHaveLength(1);
    expect(near).toEqual(check(state, { ids: ["z"] }));
    const hit = near[0]!;
    expect(hit).toMatchObject({ severity: "info", elementIds: ["a", "z"], message: expect.stringMatching(/Was the split intentional\?$/) });
    expect(hit.fix).toBeUndefined();
    expect(hit.at.x_ft * 304.8).toBeCloseTo(3000, 1);
    expect(hit.at.y_ft).toBe(0);
    expect(hit.at.z_ft * 304.8).toBeCloseTo(1200 + 2800 / 2, 1);
  });

  it.each([
    ["30 mm gap inside the join solver's reach", wall("a", 3030, 6000)],
    ["reversed orientation", wall("a", 6000, 3000)],
    ["corner", { ...second, placement: { kind: "line", start: { x: 3000, y: 0 }, end: { x: 3000, y: 3000 } } }],
    ["lateral offset", { ...second, placement: { kind: "line", start: { x: 3000, y: 1 }, end: { x: 6000, y: 1 } } }],
    ["1 mm step", { ...second, baseOffsetMm: 1 }],
    ["different height", { ...second, size: { thicknessMm: 124, heightMm: 2801 } }],
    ["different thickness", { ...second, size: { thicknessMm: 125, heightMm: 2800 } }],
    ["different assembly", { ...second, values: { "material.layer_set": "architecture.int_partition_oak_feature" } }],
    ["disabled join", { ...second, values: { ...gypsum, "join.disallow_start": true } }],
  ] as const)("skips a wall pair with a %s", (_, other) => {
    expect(check(model(first, other))).toEqual([]);
  });

  it("skips a short vertical seam, curved wall or hosted cut through the seam", () => {
    const size = { thicknessMm: 124, heightMm: 299 };
    expect(check(model({ ...first, size }, { ...second, size }))).toEqual([]);
    expect(check(model(first, second, {
      type: "set_element_placement", elementId: "a", placement: { kind: "path", levelId: "L1", start: { x: 3000, y: 0 },
        segments: [{ kind: "arc", to: { x: 6000, y: 0 }, bulge: 0.2 }], startStationMm: 0, offsetMm: 0, lateral: "center" },
    }))).toEqual([]);
    expect(check(model(first, second, {
      type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "a", s: 450, side: 1,
      size: { widthMm: 900, heightMm: 2800 },
    }))).toEqual([]);
  });

  it("does not compare soft-deleted elements or a wall with a hosted opening", () => {
    for (const state of [model(first, second), model(roof("z", 0), roof("a", 3000))]) {
      const z = { ...state.elements.z!, deleted: true };
      expect(check({ ...state, elements: { ...state.elements, z } })).toEqual([]);
    }
    expect(check(model(first, second, {
      type: "create_hosted", kind: "opening", openingType: "door", elementId: "door",
      hostId: "a", s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 },
    }))).toEqual([]);
  });

  it("does not ask about a wall with a recess", () => {
    const state = model(wall("a", 0, 3000), wall("b", 3000, 6000));
    const a = state.elements.a;
    if (a?.kind !== "wall") throw new Error("no wall");
    expect(check(state)).toHaveLength(1);
    // No command cuts a recess yet, so the wall is given one.
    const cuts = [{ id: "r", kind: "recess", face: "left", fromMm: 1000, toMm: 2000, bottomMm: 600, topMm: 2100, depthMm: 60 }] as const;
    expect(check({ ...state, elements: { ...state.elements, a: { ...a, cuts } } })).toEqual([]);
  });

  it("reviews ordinary walls but skips storefronts, whose bars and glass replace the layered body", () => {
    const pair = (wallFunction: string) => check(model(
      { type: "create_element_type", typeId: "wall-type", name: "Wall", forKinds: ["wall"], values: { ...gypsum, "architecture.wall_function": wallFunction } },
      ...[first, second].map(w => ({ ...w, typeId: "wall-type", values: {} })),
    ));
    expect(pair("INTERIOR")).toHaveLength(1);
    expect(pair("CURTAIN")).toEqual([]);
  });

  it("finds slanted seams whose corners were rounded to the saved 0.001 mm grid, but no real bend or gap", () => {
    const at = (t: number, dy = 0) => ({ x: 5000 * t, y: 3000 * t + dy });
    const slanted = (id: string, from: number, to: number, dy = 0): Create =>
      wall(id, 0, 0, { placement: { kind: "line", start: at(from), end: at(to, dy) } });
    // The cut at one third is saved as (1666.667, 1000), off the straight line.
    expect(check(model(slanted("a", 0, 1 / 3), slanted("b", 1 / 3, 1)))).toHaveLength(1);
    expect(check(model(slanted("a", 0, 1 / 3), slanted("b", 1 / 3, 1, 0.1)))).toEqual([]);

    // The side from (3000, 0) to (4000, 3000) passes y = 1000 at x = 3333.333...
    const area = (id: string, outline: { x: number; y: number }[], values: Create["values"] = metal) =>
      roof(id, 0, 0, { values, placement: { kind: "area", outline } });
    const west = area("a", [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }]);
    const eastOf = (x: number) => area("b", [{ x, y: 1000 }, { x: 7000, y: 1000 }, { x: 7000, y: 3000 }, { x: x + 2000 / 3, y: 3000 }]);
    expect(check(model(west, eastOf(3333.333)))).toHaveLength(1);
    for (const x of [3333.323, 3333.343]) expect(check(model(west, eastOf(x)))).toEqual([]);

    // Across the slope, 3333.333 mm at 1 in 4 rises 833.33325 mm. The next low edge is saved as 833.333 mm.
    const strip = (id: string, x0: number, x1: number, base: number) =>
      area(id, [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: 2000 }, { x: x0, y: 2000 }], { ...east, "architecture.base_offset_mm": base });
    expect(check(model(strip("a", 0, 3333.333, 0), strip("b", 3333.333, 6000, 833.333)))).toHaveLength(1);
    expect(check(model(strip("a", 0, 3333.333, 0), strip("b", 3333.333, 6000, 833.343)))).toEqual([]);
  });

  it("respects named attachments, construction stages and unresolved build-ups", () => {
    expect(check(model(first, second, { type: "set_wall_end_attachment", wallId: "z", end: "end", target: { wallId: "a", part: "start" } }))).toEqual([]);
    expect(check(model(first, second,
      { type: "add_construction_stage", stageId: "later", name: "Later" },
      { type: "set_construction_stage", elementIds: ["a"], stageId: "later" }))).toEqual([]);
    const values = { "material.layer_set": "unknown.assembly" };
    expect(check(model({ ...first, values }, { ...second, values }))).toEqual([]);
  });
});
