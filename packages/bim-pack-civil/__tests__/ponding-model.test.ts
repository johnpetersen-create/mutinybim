/** @jest-environment node */
import { qty } from "@permitzip/bim-units";
import { asElementId, DEFAULT_SETTINGS, draftElements, freezeElements, withElementReads, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { CIVIL_MANIFEST, WHOLE_MODEL_READ_SCOPE, type PackReadScope } from "@permitzip/bim-kernel/packs";
import { bindModelPacks, contribute, definePack, ELEMENT_KIND_POINT, LINT_RULE_POINT, PackSet, runPackLint } from "@permitzip/bim-pack";
import { CIVIL_GRADING_DIAGNOSTICS_READ } from "../src/pack-reads";
import { GRADING_LINT_RULES, WATER_TRAPPED_RULE, pondingFindings } from "../src/grading-checks";
import { readSurfacePonding } from "../src/ponding-model";
import { GRADING_SURFACE_KIND_ROW, gradingSurfaceRecord } from "../src/surfaces";
import { FEATURE_LINE_KIND_ROW } from "../src/feature-lines";
import { CIVIL_CLASS, CIVIL_PARAM } from "../src/ids";
const pack = PackSet.create([definePack(CIVIL_MANIFEST, [
    contribute(ELEMENT_KIND_POINT, [GRADING_SURFACE_KIND_ROW, FEATURE_LINE_KIND_ROW]),
    contribute(LINT_RULE_POINT, GRADING_LINT_RULES),
  ])]);

function model(elements: Record<string, BimElement>): ModelState {
  bindModelPacks("ponding", pack);
  return { modelId: "ponding", revision: 0 as ModelState["revision"], elements, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
}

function dish(id = "yard", dx = 0, dy = 0, depth = 300, role: "existing" | "proposed" = "proposed") {
  return gradingSurfaceRecord(asElementId(id), {
    id, name: id, role, linearUnit: "mm", sourceLinearUnit: "mm",
    points: [[0, 0, 300], [2000, 0, 300], [2000, 2000, 300], [0, 2000, 300], [1000, 1000, 300 - depth]]
      .map(([x = 0, y = 0, z = 0], i) => ({ id: String(i), easting: qty("length", x + dx, "mm"), northing: qty("length", y + dy, "mm"), elevation: qty("length", z, "mm") })),
    faces: [{ a: 0, b: 1, c: 4 }, { a: 1, b: 2, c: 4 }, { a: 2, b: 3, c: 4 }, { a: 3, b: 0, c: 4 }],
  });
}

function inlet(rim: number | null, x = 1000, y = 1000): BimElement {
  return { id: "drain", kind: "part", classId: CIVIL_CLASS.stormInlet,
    mark: "Drain", position: { x, y }, levelId: "level",
    values: rim === null ? {} : { [CIVIL_PARAM.rimElevation]: rim } } as unknown as BimElement;
}

function basin(holes = false): BimElement {
  const outline = [{ x: -100, y: -100 }, { x: 2100, y: -100 }, { x: 2100, y: 2100 }, { x: -100, y: 2100 }];
  return { id: "basin", kind: "slab", classId: CIVIL_CLASS.basinBase, outline,
    ...(holes ? { placement: { kind: "area", outline, holes: [[{ x: 900, y: 900 }, { x: 1100, y: 900 }, { x: 1100, y: 1100 }, { x: 900, y: 1100 }]] } } : {}) } as unknown as BimElement;
}
const record = (el: BimElement) => ({ [el.id]: el });

describe("native model ponding integration", () => {
  const yard = dish();
  it("warns through the real pack lint and reports volume by exact triangle integration", () => {
    const m = model(record(yard));
    const out = readSurfacePonding(m.elements)[0]!;
    expect(out.result.status).toBe("ok");
    expect(out.result.pockets[0]).toMatchObject({ depthMm: 300, areaMm2: 4000000, volumeMm3: 400000000, classification: "ponding" });
    expect(runPackLint(m, pack)).toEqual(expect.arrayContaining([expect.objectContaining({ rule: WATER_TRAPPED_RULE, severity: "warning", elementIds: ["yard"] })]));
  });
  it("excludes demolished terrain, inlets and basin intent from the finished surface", () => {
    const temporary = (el: BimElement): BimElement => ({ ...el, phaseDemolished: "phase-new" });
    expect(readSurfacePonding({ yard: temporary(yard) })).toEqual([]);
    const complete = readSurfacePonding({ yard, cut: temporary(dish("cut")), drain: temporary(inlet(0)), basin: temporary(basin()) });
    expect(complete).toHaveLength(1);
    expect(complete[0]?.result.pockets[0]).toMatchObject({ depthMm: 300, classification: "ponding" });
    expect(readSurfacePonding({ yard, drain: inlet(0) })[0]?.result.pockets).toEqual([]);
  });
  it("keeps shared ponding results immutable across pack reads and lint", () => {
    const m = model(record(yard));
    const read = CIVIL_GRADING_DIAGNOSTICS_READ.run(m, {}, WHOLE_MODEL_READ_SCOPE) as { ponding: ReturnType<typeof readSurfacePonding> };
    const result = read.ponding[0]?.result;
    const pocket = result?.pockets[0];
    if (!result || !pocket) throw new Error("Expected one pocket in the dish");
    expect(Object.isFrozen(result.pockets)).toBe(true);
    expect(Object.isFrozen(pocket)).toBe(true);
    expect(Object.isFrozen(pocket.lowPoint)).toBe(true);
    expect(Object.isFrozen(pocket.footprint[0]?.[0])).toBe(true);
    expect(readSurfacePonding(m.elements)[0]?.result).toBe(result);
    expect(pondingFindings(m.elements)).toHaveLength(1);
  });
  it("withholds ponding and its findings when a script lacks any required inventory", () => {
    const read = (m: ModelState, scope?: PackReadScope) => CIVIL_GRADING_DIAGNOSTICS_READ.run(m, {}, scope) as {
      ponding: ReturnType<typeof readSurfacePonding>;
      findings: { rule: string; message: string }[];
      problems: string[];
    };
    const full = model({ yard, drain: inlet(0) });
    expect(read(full, WHOLE_MODEL_READ_SCOPE).ponding[0]?.result.pockets).toHaveLength(0);
    const slice = model({ yard });
    // Warm the cache with the same records before checking the slice.
    expect(read(slice, WHOLE_MODEL_READ_SCOPE).ponding[0]?.result.pockets).toHaveLength(1);
    for (const missing of ["civil.grading_surface", "part", "slab"]) {
      const incomplete = read(slice, { holdsAll: kind => kind !== missing });
      expect(incomplete.ponding[0]?.result).toMatchObject({ status: "not-proven", pockets: [] });
      expect(incomplete.problems.join(" ")).toContain(missing);
      expect(incomplete.findings.filter(f => f.rule === WATER_TRAPPED_RULE).map(f => f.message)).toEqual([expect.stringMatching(/not proven/)]);
    }
    expect(read(slice).ponding[0]?.result.status).toBe("not-proven");
    expect(read(model({}), { holdsAll: () => false }).problems.join(" ")).toContain("civil.grading_surface");
    const kinds = new Set(["civil.grading_surface", "part", "slab"]);
    expect(read(full, { holdsAll: kind => kinds.has(kind) }).ponding[0]?.result).toMatchObject({ status: "ok", pockets: [] });
  });
  it("reads only the three indexed kinds when reusing a ponding analysis", () => {
    const first = readSurfacePonding({ yard });
    const { result, reads } = withElementReads({ yard }, elements => readSurfacePonding(elements));
    expect(result).toBe(first);
    expect(reads.all).toBe(false);
    expect(reads.kinds).toEqual(new Set(["civil.grading_surface", "part", "slab"]));
  });
  it("does not revisit unrelated parts or slabs after a single edit", () => {
    let visits = 0;
    const ordinary = (el: BimElement) => Object.defineProperty(el, "classId", {
      get() { visits++; return "unrelated"; },
    });
    const base = freezeElements({ yard, drain: ordinary(inlet(100)), basin: ordinary(basin()) });
    const first = readSurfacePonding(base);
    expect(visits).toBeGreaterThan(0);
    visits = 0;
    const draft = draftElements(base);
    draft.other = Object.assign(inlet(100), { id: asElementId("other"), classId: "unrelated" });
    const next = freezeElements(draft);
    const { result, reads } = withElementReads(next, elements => readSurfacePonding(elements));
    expect(result).toBe(first);
    expect(reads.all).toBe(false);
    expect(reads.kinds).toEqual(new Set(["civil.grading_surface", "part", "slab"]));
    expect(visits).toBe(0);
  });

  it("tracks changing inlet and basin membership through previews, commits and undo", () => {
    const base = freezeElements({ yard, drain: inlet(0) });
    const pockets = (elements: ModelState["elements"]) => readSurfacePonding(elements)[0]?.result.pockets;
    expect(pockets(base)).toHaveLength(0);
    const edit = draftElements(base);
    edit.drain = inlet(100);
    expect(pockets(edit)?.[0]?.depthMm).toBe(100);
    delete edit.drain;
    expect(pockets(edit)?.[0]?.depthMm).toBe(300);
    edit.basin = basin();
    expect(pockets(edit)?.[0]?.classification).toBe("intended-basin");
    const saved = freezeElements(edit);
    expect(pockets(saved)?.[0]?.classification).toBe("intended-basin");
    expect(readSurfacePonding(saved, 25, "missing parts")[0]?.result.status).toBe("not-proven");
    expect(pockets(base)).toHaveLength(0);
    expect(pockets(saved)?.[0]?.classification).toBe("intended-basin");
    const reclassify = draftElements(saved);
    reclassify.basin = Object.assign(basin(), { classId: "unrelated" });
    expect(pockets(freezeElements(reclassify))?.[0]?.classification).toBe("ponding");
  });

  it("a 40 by 30 m apron reports its 300 mm dish through the read and the lint", () => {
    const points = Array.from({ length: 63 }, (_, i) => {
      const x = (i % 9) * 5000, y = Math.floor(i / 9) * 5000, r = Math.hypot(x - 20000, y - 15000);
      return { id: String(i), easting: qty("length", x, "mm"), northing: qty("length", y, "mm"), elevation: qty("length", 100000 - Math.max(0, 300 * (1 - r / 12000)), "mm") };
    });
    const faces = Array.from({ length: 48 }, (_, i) => { const a = Math.floor(i / 8) * 9 + i % 8; return [{ a, b: a + 1, c: a + 10 }, { a, b: a + 10, c: a + 9 }]; }).flat();
    const apron = gradingSurfaceRecord(asElementId("apron"), { id: "apron", name: "Apron", role: "proposed", linearUnit: "mm", sourceLinearUnit: "mm", points, faces });
    const m = model({ apron }), out = CIVIL_GRADING_DIAGNOSTICS_READ.run(m, {}, WHOLE_MODEL_READ_SCOPE) as {
      ponding: ReturnType<typeof readSurfacePonding>;
    };
    const pocket = out.ponding[0]?.result.pockets[0];
    expect(pocket?.depthMm).toBe(300);
    expect((pocket?.areaMm2 ?? 0) / 1e6).toBeCloseTo(750, 6);
    expect((pocket?.volumeMm3 ?? 0) / 1e9).toBeCloseTo(46.420631, 5);
    expect(runPackLint(m, pack).some(f => f.rule === WATER_TRAPPED_RULE)).toBe(true);
  });
  it("passes 25mm default, supports an explicit smaller threshold, excludes existing terrain", () => {
    const shallow = dish("shallow", 0, 0, 9);
    expect(pondingFindings(record(shallow))).toHaveLength(0);
    expect(pondingFindings(record(shallow), { minPondingDepthMm: 5 })).toHaveLength(1);
    expect(runPackLint(model(record(shallow)), pack, { config: { rule_overrides: { [WATER_TRAPPED_RULE]: { params: { minPondingDepthMm: 5 } } } } }).filter(f => f.rule === WATER_TRAPPED_RULE)).toHaveLength(1);
    expect(readSurfacePonding(record(dish("old", 0, 0, 300, "existing")))).toHaveLength(0);
  });
  it("solves the ground once per lint when the depth setting is changed", () => {
    const m = model(record(dish("tuned", 0, 0, 40)));
    const solved = readSurfacePonding(m.elements, 5);
    runPackLint(m, pack, { config: { rule_overrides: { [WATER_TRAPPED_RULE]: { params: { minPondingDepthMm: 5 } } } } });
    expect(readSurfacePonding(m.elements, 5)).toBe(solved);
  });
  it("a high inlet preserves 100mm, and an unknown rim is not proven", () => {
    const high = readSurfacePonding({ yard, drain: inlet(100) })[0]!;
    expect(high.result.pockets[0]).toMatchObject({ depthMm: 100, classification: "ponding", spill: { kind: "inlet", id: "drain" } });
    const missing = readSurfacePonding({ yard, drain: inlet(null) })[0]!;
    expect(missing.result.pockets[0]).toMatchObject({ classification: "not-proven" });
    expect(pondingFindings({ yard, drain: inlet(null) })[0]?.message).toMatch(/not proven/);
    expect(readSurfacePonding({ yard, drain: inlet(0) })[0]?.result.pockets).toHaveLength(0);
  });
  it("a declared basin covers the pocket; holed basin does not exempt", () => {
    expect(readSurfacePonding({ yard, basin: basin() })[0]?.result.pockets[0]).toMatchObject({ classification: "intended-basin", basinId: "basin" });
    const holed = readSurfacePonding({ yard, basin: basin(true) })[0]!;
    expect(holed.result.pockets[0]?.classification).toBe("ponding");
    expect(holed.result.excludedChecks.join(" ")).toMatch(/unsupported holes/);
  });
  it("exposes complete covering-basin IDs through the model reader without changing its representative", () => {
    const large = Object.assign(basin(), { id: asElementId("z-basin") });
    const small = { ...basin(), id: asElementId("a-basin"), outline: [{ x: -1, y: -1 }, { x: 2001, y: -1 }, { x: 2001, y: 2001 }, { x: -1, y: 2001 }] } as BimElement;
    for (const elements of [{ yard, ...record(large), ...record(small) }, { yard, ...record(small), ...record(large) }]) {
      const p = readSurfacePonding(elements)[0]?.result.pockets[0];
      expect(p).toMatchObject({ classification: "intended-basin", basinId: "a-basin", coveringBasinIds: ["a-basin", "z-basin"], volumeMm3: 400000000 });
      expect(Object.isFrozen(p?.coveringBasinIds)).toBe(true);
      expect(pondingFindings(elements)).toHaveLength(0);
    }
    const saved = freezeElements({ yard, ...record(small), ...record(large) }), next = draftElements(saved);
    delete next[small.id];
    const p = readSurfacePonding(freezeElements(next))[0]?.result.pockets[0];
    expect(p).toMatchObject({ basinId: "z-basin", coveringBasinIds: ["z-basin"], volumeMm3: 400000000 });
    expect(readSurfacePonding(saved)[0]?.result.pockets[0]).toMatchObject({ coveringBasinIds: ["a-basin", "z-basin"] });
  });
  it("ignores saved soft-deleted inlets, basins and proposed surfaces", () => {
    const deleted = (el: BimElement) => ({ ...el, deleted: true }) as BimElement;
    const drain = inlet(0), storage = basin();
    expect(readSurfacePonding({ yard, drain })[0]?.result.pockets).toHaveLength(0);
    expect(readSurfacePonding({ yard, drain: deleted(drain) })[0]?.result.pockets[0]).toMatchObject({ depthMm: 300, classification: "ponding" });
    expect(pondingFindings({ yard, drain: deleted(drain) })).toHaveLength(1);
    expect(readSurfacePonding({ yard, basin: storage })[0]?.result.pockets[0]?.classification).toBe("intended-basin");
    expect(readSurfacePonding({ yard, basin: deleted(storage) })[0]?.result.pockets[0]?.classification).toBe("ponding");
    expect(pondingFindings({ yard, basin: deleted(storage) })).toHaveLength(1);
    expect(readSurfacePonding({ yard: deleted(yard) })).toEqual([]);
    const conflicted = dish("other", 1000);
    expect(readSurfacePonding({ yard, other: deleted(conflicted) })).toEqual(readSurfacePonding({ yard }));
  });
  it("names both overlapping proposed surfaces, while touching or disjoint surfaces are independent", () => {
    const overlapping = dish("neighbor", 1999, 0), touching = dish("neighbor", 2000, 0), far = dish("neighbor", 3000, 0);
    const conflict = readSurfacePonding({ yard, neighbor: overlapping });
    expect(conflict).toHaveLength(2);
    expect(conflict.every(s => s.result.status === "not-proven" && s.result.reason?.includes("yard") && s.result.reason?.includes("neighbor"))).toBe(true);
    expect(readSurfacePonding({ yard, neighbor: touching }).every(s => s.result.status === "ok")).toBe(true);
    expect(readSurfacePonding({ yard, neighbor: far }).every(s => s.result.status === "ok")).toBe(true);
  });
  it("malformed proposed record is never silently dropped", () => {
    const broken = { ...dish("broken"), faces: [{ a: 0, b: 1, c: 99 }] } as unknown as BimElement;
    expect(readSurfacePonding({ yard, broken }).every(s => s.result.status === "not-proven")).toBe(true);
    expect(pondingFindings({ broken })[0]?.message).toMatch(/not proven.*broken/i);
    expect(readSurfacePonding({ broken })[0]?.atMm).toBeNull();
  });
  it("reuses the exact scoped receipt on unrelated edits, misses on changed rim / proposed geometry", () => {
    const first = readSurfacePonding({ yard });
    expect(readSurfacePonding({ yard, unrelated: { id: "unrelated", kind: "level", name: "Different", elevationMm: 0 } as BimElement })).toBe(first);
    expect(readSurfacePonding({ yard, drain: inlet(100) })).not.toBe(first);
    const replacement = dish("yard", 0, 0, 50);
    expect(readSurfacePonding({ yard: replacement })[0]?.result.pockets[0]?.depthMm).toBe(50);
  });
  it("unknown and known pockets on one surface keep distinct native finding identities", () => {
    const points = Array.from({ length: 15 }, (_, i) => {
      const x = (i % 5) * 1000, y = Math.floor(i / 5) * 1000, z = i === 6 || i === 8 ? 0 : i % 5 === 2 ? 400 : i % 5 >= 3 ? 200 : 300;
      return { id: String(i), easting: qty("length", x, "mm"), northing: qty("length", y, "mm"), elevation: qty("length", z, "mm") };
    });
    const faces = Array.from({ length: 8 }, (_, i) => {
      const a = Math.floor(i / 4) * 5 + i % 4;
      return [{ a, b: a + 1, c: a + 6 }, { a, b: a + 6, c: a + 5 }];
    }).flat();
    const double = gradingSurfaceRecord(asElementId("double"), { id: "double", name: "two pockets", role: "proposed", linearUnit: "mm", sourceLinearUnit: "mm", points, faces });
    const m = model({ double, drain: inlet(null) });
    const found = runPackLint(m, pack).filter(f => f.rule === WATER_TRAPPED_RULE);
    expect(found).toHaveLength(2);
    expect(new Set(found.map(f => f.id)).size).toBe(2);
    expect(found.some(f => f.message.includes("not proven"))).toBe(true);
    expect(found.some(f => f.message.includes("trapped water"))).toBe(true);
  });
  it("native read exposes exact typed ponding and configurable choice", () => {
    const m = model({ yard });
    const value = CIVIL_GRADING_DIAGNOSTICS_READ.run(m, { surfaceId: "yard", minPondingDepthMm: 10 }, WHOLE_MODEL_READ_SCOPE) as {
      ponding: ReturnType<typeof readSurfacePonding>;
      findings: {
        rule: string;
      }[];
    };
    expect(value.ponding[0]?.result.thresholdMm).toBe(10);
    expect(value.ponding[0]?.result.pockets[0]?.volumeMm3).toBe(400000000);
    expect(value.findings.some(f => f.rule === WATER_TRAPPED_RULE)).toBe(true);
    expect(value.ponding[0]?.result.excludedChecks.join(" ")).toMatch(/downstream drainage/i);
  });
});
