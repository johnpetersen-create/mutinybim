/** @jest-environment node */
import { anchorPointsFieldPath, isResolvableFieldPath, resolveField, parseFieldTemplate, anchorPointLines, asElementId, DEFAULT_SETTINGS, partTypeDefinitionSchema, supportAnchorPoints, type BimElement, type ModelState } from "../src";

const ver = { version: 1, authoredRev: {} };
const part = (level: string) => ({ ...ver, partition: { level, zone: "Z1", discipline: "mechanical" as const } });

/** A level at 0 and 3600, a 200 mm slab on the upper one 10 m square with a 1 m hole, a beam under it along y = 5000. */
function frame(extra: BimElement[] = []): ModelState {
  const els: BimElement[] = [
    { ...ver, id: asElementId("L1"), kind: "level", name: "Level 1", elevationMm: 0 },
    { ...ver, id: asElementId("L2"), kind: "level", name: "Level 2", elevationMm: 3600 },
    {
      ...part("Level 2"), id: asElementId("slab"), kind: "slab", thickness: 200,
      outline: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 10_000 }, { x: 0, y: 10_000 }],
      placement: {
        kind: "area", levelId: "L2", offsetMm: 0, vertical: "top",
        outline: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 10_000 }, { x: 0, y: 10_000 }],
        holes: [[{ x: 7000, y: 7000 }, { x: 8000, y: 7000 }, { x: 8000, y: 8000 }, { x: 7000, y: 8000 }]],
      },
    } as unknown as BimElement,
    {
      ...part("Level 2"), id: asElementId("bm"), kind: "beam", sectionName: "W12x26", start: { x: 0, y: 5000 }, end: { x: 10_000, y: 5000 }, widthMm: 200, depthMm: 400,
      placement: { kind: "line", levelId: "L2", start: { x: 0, y: 5000 }, end: { x: 10_000, y: 5000 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" },
    } as unknown as BimElement,
    ...extra,
  ];
  return { modelId: "anchors", revision: 0 as ModelState["revision"], elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
}

const rod = (x: number) => ({ kind: "cylinder", axis: "z", center: [x, 0, 300], radius: 5, height: 600 });
function type(id: string, geometry: unknown[]): BimElement {
  const definition = partTypeDefinitionSchema.parse({
    familyName: "Support", typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry, symbol: [{ kind: "rect", center: [0, 0], size: [100, 100] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
  });
  return { ...ver, id: asElementId(id), kind: "part_type", definition } as BimElement;
}
function support(id: string, typeId: string, at: { x: number; y: number }, extra: Record<string, unknown> = {}): BimElement {
  return {
    ...part("Level 1"), id: asElementId(id), kind: "part", typeId: asElementId(typeId), levelId: asElementId("L1"), position: at,
    offsetMm: 2800, rotationDeg: 0, mark: id.toUpperCase(), values: {}, supportedRunId: asElementId("run-s1"), ...extra,
  } as BimElement;
}

const trapezeType = type("trapeze", [{ kind: "box", center: [0, 0, 0], size: [900, 41, 41] }, rod(-400), rod(400), rod(400)]);
const hangerType = type("clevis", [{ kind: "box", center: [0, 0, 0], size: [80, 80, 40] }]);

describe("support anchor points", () => {
  it("keeps the chosen review distance on a live sheet after reload", () => {
    const model = frame([hangerType, support("h1", "clevis", { x: 200, y: 3000 })]);
    const path = anchorPointsFieldPath(304.8, 0);
    expect(parseFieldTemplate(`{${path}}`).ok).toBe(true);
    expect(isResolvableFieldPath(path)).toBe(true);
    expect(isResolvableFieldPath("anchor_points.edgeMm1e999.beamMm0")).toBe(false);
    const reloaded = JSON.parse(JSON.stringify({ model, path })) as { model: ModelState; path: string };
    for (const row of [{ model, path }, reloaded]) {
      expect(resolveField(row.model.elements, "h1", row.path).text).toContain("SLAB EDGE");
      expect(resolveField(row.model.elements, "h1", anchorPointsFieldPath()).text).toContain("clear");
      expect(resolveField(row.model.elements, "h1", anchorPointsFieldPath(200, 0)).text).toContain("clear");
    }
  });

  it("projects each rod of a two-rod trapeze to the slab underside, turned with the part", () => {
    const m = frame([trapezeType, support("t1", "trapeze", { x: 2000, y: 2000 }, { rotationDeg: 90 })]);
    const set = supportAnchorPoints(m);
    expect(set.unhosted).toEqual([]);
    expect(set.points.map((p) => [p.id, p.at, p.hostSlabId, p.dropMm, p.source, p.runId])).toEqual([
      ["t1#1", { x: 2000, y: 1600, z: 3400 }, "slab", 600, "rod", "run-s1"],
      ["t1#2", { x: 2000, y: 2400, z: 3400 }, "slab", 600, "rod", "run-s1"],
    ]);
    expect(set.points[0]).toMatchObject({ code: "anchor", flags: [], edgeDistanceMm: 1600, beamDistanceMm: 3300, openingDistanceMm: 7359 });
    expect(set.siteDefined).toBe(false);
    expect(set.points[0]?.site).toEqual({ eastWest: 2000, northSouth: 1600, elevation: 3400 });
  });

  it("gives a hanger with no rods one point at its insertion, flagged near a slab edge", () => {
    const set = supportAnchorPoints(frame([hangerType, support("h1", "clevis", { x: 100, y: 3000 })]));
    expect(set.points).toMatchObject([{ id: "h1#1", source: "insertion", at: { x: 100, y: 3000, z: 3400 }, edgeDistanceMm: 100, flags: ["slab_edge"] }]);
  });

  it("reports a support with nothing above it and never exports its point", () => {
    const set = supportAnchorPoints(frame([hangerType, support("out", "clevis", { x: 12_000, y: 3000 })]));
    expect(set.points).toEqual([]);
    expect(set.unhosted).toEqual([{ id: "out#1", supportId: "out", mark: "OUT", runId: "run-s1", at: { x: 12_000, y: 3000 }, reason: "No slab or deck above this point." }]);
  });

  it("drills a point under a beam into the beam's bottom, and flags one beside it", () => {
    const m = frame([hangerType, support("on", "clevis", { x: 3000, y: 5050 }), support("by", "clevis", { x: 3000, y: 5200 })]);
    const [by, on] = supportAnchorPoints(m).points;
    expect(on).toMatchObject({ id: "on#1", beamId: "bm", at: { z: 3200 }, beamDistanceMm: 0, flags: ["on_beam"] });
    expect(by).toMatchObject({ id: "by#1", beamId: null, at: { z: 3400 }, beamDistanceMm: 100, flags: ["near_beam"] });
  });

  it("skips a deleted beam and drills into the live slab above it", () => {
    const m = frame([hangerType, support("on", "clevis", { x: 3000, y: 5050 })]);
    const bm = m.elements.bm;
    if (bm?.kind !== "beam") throw new Error("Expected a beam");
    const removed = { ...bm, deleted: true };
    const current = supportAnchorPoints({ ...m, elements: { ...m.elements, bm: removed } });
    expect(current.points).toMatchObject([{ beamId: null, at: { z: 3400 } }]);
  });

  it("only uses structure standing when this support is installed", () => {
    const m = frame([hangerType, support("now", "clevis", { x: 3000, y: 5050 }),
      support("old", "clevis", { x: 3000, y: 5050 }, { phaseCreated: "phase-existing" })]);
    const { slab, bm } = m.elements;
    if (slab?.kind !== "slab" || bm?.kind !== "beam") throw new Error("Expected structure");
    const removed = { phaseCreated: "phase-existing", phaseDemolished: "phase-new" };
    const current = supportAnchorPoints({ ...m, elements: { ...m.elements, bm: { ...bm, ...removed } } });
    expect(current.points).toMatchObject([{ supportId: "now", beamId: null, beamDistanceMm: null, at: { z: 3400 } }]);
    expect(current.unhosted).toMatchObject([{ supportId: "old" }]);
    const past = supportAnchorPoints({ ...m, elements: { ...m.elements, slab: { ...slab, ...removed } } });
    expect(past.points).toMatchObject([{ supportId: "old", beamId: null, at: { z: 3400 } }]);
    expect(past.unhosted).toMatchObject([{ supportId: "now" }]);
  });

  it("keeps the first equal-height slab even when it spans more than the nearby grid", () => {
    const m = frame([hangerType, support("a", "clevis", { x: 2000, y: 2000 })]);
    const { slab } = m.elements;
    if (slab?.kind !== "slab" || slab.placement?.kind !== "area") throw new Error("Expected slab");
    const outline = slab.outline.map(({ x, y }) => ({ x: x * 20, y: y * 20 }));
    const broad = { ...slab, outline, placement: { ...slab.placement, outline }, id: asElementId("broad") };
    expect(supportAnchorPoints({ ...m, elements: { broad, ...m.elements } }).points[0]?.hostSlabId).toBe("broad");
    expect(supportAnchorPoints({ ...m, elements: { ...m.elements, broad } }).points[0]?.hostSlabId).toBe("slab");
  });

  it("flags a point in or near an opening, filters by level and names what it skips", () => {
    const m = frame([hangerType, support("hole", "clevis", { x: 7500, y: 7500 }), support("nb", "clevis", { x: 6900, y: 7500 })]);
    const all = supportAnchorPoints(m);
    expect(all.points.map((p) => [p.id, p.openingDistanceMm, p.flags])).toEqual([["hole#1", 0, ["opening"]], ["nb#1", 100, ["opening"]]]);
    const zero = supportAnchorPoints(m, { edgeZoneMm: 0 });
    expect(zero.points.map((p) => [p.id, p.openingDistanceMm, p.flags])).toEqual([["hole#1", 0, ["opening"]], ["nb#1", 100, []]]);
    expect(anchorPointLines(zero)[0]).toContain("DO NOT DRILL at opening in slab");
    expect(anchorPointLines(zero)[1]).toContain("drill ");
    expect(supportAnchorPoints(m, { levelIds: ["L2"] }).points).toEqual([]);
    expect(supportAnchorPoints(m, { supportIds: ["nb", "slab", "gone"], levelIds: ["L1"] })).toMatchObject({
      points: [{ id: "nb#1" }],
      skipped: [{ supportId: "slab", reason: "slab is a slab, not a placed part." }, { supportId: "gone", reason: "gone is not in the model." }],
    });
  });

  it("tests a beam's square end: a point just past it is beside the beam, not on it", () => {
    const short = {
      ...part("Level 2"), id: asElementId("short"), kind: "beam", sectionName: "W8x10", start: { x: 1000, y: 2000 }, end: { x: 3000, y: 2000 }, widthMm: 200, depthMm: 400,
      placement: { kind: "line", levelId: "L2", start: { x: 1000, y: 2000 }, end: { x: 3000, y: 2000 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" },
    } as unknown as BimElement;
    const m = frame([short, hangerType, support("past", "clevis", { x: 3050, y: 2000 }), support("under", "clevis", { x: 2950, y: 2080 })]);
    const set = supportAnchorPoints(m, { supportIds: ["past", "under"] });
    expect(set.points.map((p) => [p.id, p.beamId, p.at.z, p.beamDistanceMm, p.flags])).toEqual([
      ["past#1", null, 3400, 50, ["near_beam"]],
      ["under#1", "short", 3200, 0, ["on_beam"]],
    ]);
  });

  it("drills into a turned-down slab edge at the thickening's bottom, and through the taper in between", () => {
    const thick = {
      ...part("Level 2"), id: asElementId("slab"), kind: "slab", thickness: 200,
      outline: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 10_000 }, { x: 0, y: 10_000 }],
      placement: { kind: "area", levelId: "L2", offsetMm: 0, vertical: "top", outline: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 10_000 }, { x: 0, y: 10_000 }] },
      edgeThickenings: [{ id: "te1", run: { from: { x: 0, y: 0 }, to: { x: 10_000, y: 0 }, ordinal: 0, edgeCount: 1, vertexCount: 4 }, widthMm: 600, depthMm: 400, profile: "tapered", bottomWidthMm: 300 }],
    } as unknown as BimElement;
    const plain = frame([hangerType, support("band", "clevis", { x: 5000, y: 200 }), support("taper", "clevis", { x: 5000, y: 450 }), support("field", "clevis", { x: 5000, y: 3000 })]);
    const m: ModelState = { ...plain, elements: { ...plain.elements, slab: thick } };
    const set = supportAnchorPoints(m, { supportIds: ["band", "taper", "field"] });
    expect(set.points.map((p) => [p.id, p.hostSlabId, p.at.z, p.dropMm])).toEqual([
      ["band#1", "slab", 3000, 200],
      ["taper#1", "slab", 3200, 400],
      ["field#1", "slab", 3400, 600],
    ]);
  });
});
