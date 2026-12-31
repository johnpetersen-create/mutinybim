/** @jest-environment node */
import { DEFAULT_SETTINGS, asElementId, executeCommand, partTypeDefinitionSchema, supportAnchorPoints, withUpgradePolicy, type BimElement, type Command, type ModelState } from "../src";
import { exportTo, layoutBasisOf, layoutPointFromSite, readLayoutPoints, readLayoutPointsCsv } from "../src/formats";

const ver = { version: 1, authoredRev: {} };
const inLevel = (level: string) => ({ ...ver, partition: { level, zone: "Z1", discipline: "mechanical" as const } });

/** Levels at 0 and 3600; a 200 mm slab on the upper one, 10 m square with a 1 m hole at (7..8 m, 7..8 m). */
function frame(extra: BimElement[] = []): ModelState {
  const els: BimElement[] = [
    { ...ver, id: asElementId("L1"), kind: "level", name: "Level 1", elevationMm: 0 },
    { ...ver, id: asElementId("L2"), kind: "level", name: "Level 2", elevationMm: 3600 },
    {
      ...inLevel("Level 2"), id: asElementId("slab"), kind: "slab", thickness: 200,
      outline: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 10_000 }, { x: 0, y: 10_000 }],
      placement: {
        kind: "area", levelId: "L2", offsetMm: 0, vertical: "top",
        outline: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 10_000 }, { x: 0, y: 10_000 }],
        holes: [[{ x: 7000, y: 7000 }, { x: 8000, y: 7000 }, { x: 8000, y: 8000 }, { x: 7000, y: 8000 }]],
      },
    } as unknown as BimElement,
    ...extra,
  ];
  return { modelId: "layout-anchors", revision: 0 as ModelState["revision"], elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
}

const rod = (x: number) => ({ kind: "cylinder", axis: "z", center: [x, 0, 300], radius: 5, height: 600 });
function type(id: string, geometry: unknown[]): BimElement {
  const definition = partTypeDefinitionSchema.parse({
    familyName: "Support", typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry, symbol: [{ kind: "rect", center: [0, 0], size: [100, 100] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
  });
  return { ...ver, id: asElementId(id), kind: "part_type", definition } as BimElement;
}
function part(id: string, typeId: string, at: { x: number; y: number }, extra: Record<string, unknown> = {}): BimElement {
  return {
    ...inLevel("Level 1"), id: asElementId(id), kind: "part", typeId: asElementId(typeId), levelId: asElementId("L1"), position: at,
    offsetMm: 2800, rotationDeg: 0, mark: id.toUpperCase(), values: {}, supportedRunId: asElementId("run-s1"), ...extra,
  } as BimElement;
}

const trapeze = type("trapeze", [{ kind: "box", center: [0, 0, 0], size: [900, 41, 41] }, rod(-400), rod(400)]);
const clevis = type("clevis", [{ kind: "box", center: [0, 0, 0], size: [80, 80, 40] }]);

/** A trapeze (two rods) and a hanger under the slab, a hanger under the slab's hole, one off the slab, and a plain part that carries nothing. */
function supports(): ModelState {
  return frame([
    trapeze, clevis,
    part("t1", "trapeze", { x: 2000, y: 2000 }),
    part("h1", "clevis", { x: 5000, y: 3000 }),
    part("h-hole", "clevis", { x: 7500, y: 7500 }),
    part("h-out", "clevis", { x: 12_000, y: 3000 }),
    part("eq-1", "clevis", { x: 4000, y: 6000 }, { supportedRunId: undefined, offsetMm: 450, mark: "AHU-1" }),
  ]);
}

function withSite(model: ModelState, cmds: readonly Command[]): ModelState {
  let m = model;
  for (const c of cmds) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = r.model;
  }
  return m;
}

describe("layout points from parts and ceiling anchors", () => {
  it("takes each named part's insertion point, named by its mark, and says why others are left out", () => {
    const m = frame([clevis, part("eq-1", "clevis", { x: 4000, y: 6000 }, { offsetMm: 450, mark: "AHU-1" }),
      part("eq-2", "clevis", { x: 1000, y: 1000 }, { mark: "" }),
      part("eq-up", "clevis", { x: 1000, y: 1000 }, { levelId: asElementId("L2") }),
      part("eq-plan", "clevis", { x: 1000, y: 1000 }, { planned: { levelId: "L1" } })]);
    const read = readLayoutPoints(m, { levelId: "L1", parts: ["eq-1", "eq-2", "eq-up", "eq-plan", "slab", "nope"] });
    expect(read.points.map((p) => [p.name, p.code, p.x, p.y, p.z, p.sourceIds])).toEqual([
      ["AHU-1", "part", 4000, 6000, 450, ["eq-1"]],
      ["eq-2", "part", 1000, 1000, 2800, ["eq-2"]],
    ]);
    expect(read.skipped).toEqual([
      "Part EQ-UP is not on Level 1.",
      "Part EQ-PLAN is not placed yet.",
      "slab is not a part.",
      "nope is not a part.",
    ]);
  });

  it("names each support's drill holes <mark>-A<n> at the slab underside, the same holes as the anchor read", () => {
    const m = supports();
    const read = readLayoutPoints(m, { levelId: "L1", anchors: true });
    expect(read.points.map((p) => [p.name, p.code, p.x, p.y, p.z])).toEqual([
      ["H1-A1", "anchor", 5000, 3000, 3400],
      ["T1-A1", "anchor", 1600, 2000, 3400],
      ["T1-A2", "anchor", 2400, 2000, 3400],
    ]);
    const kernel = supportAnchorPoints(m, { levelIds: ["L1"] });
    const drillable = kernel.points.filter((p) => p.openingDistanceMm !== 0);
    expect(read.points.map((p) => [p.x, p.y, p.z])).toEqual(drillable.map((p) => [p.at.x, p.at.y, p.at.z]));
    // A hole in the slab's opening has nothing to drill into, and a rod off the slab has no host: both are listed, never written.
    expect(read.skipped).toEqual([
      "Anchor H-HOLE-A1 is inside an opening in slab: nothing to drill into, so it is not in the file.",
      "Anchor h-out#1 of H-OUT: No slab or deck above this point. It is not in the file.",
    ]);
    expect(read.points[0]?.sourceIds).toEqual(["h1", "slab"]);
  });

  it("does not invent holes when support selections overlap", () => {
    const once = readLayoutPoints(supports(), { levelId: "L1", anchors: ["h1", "t1", "h-out"] });
    const twice = readLayoutPoints(supports(), { levelId: "L1", anchors: ["h1", "t1", "h-out", "h1", "t1", "h-out"] });
    expect(twice).toEqual(once);
  });

  it("leaves deleted supports and deleted or unreadable drill surfaces out of the file", () => {
    const m = supports();
    const { slab, h1 } = m.elements;
    if (slab?.kind !== "slab" || slab.placement?.kind !== "area" || h1?.kind !== "part") throw new Error("Expected a support and a floor");
    const deleted = { deleted: true };
    const gone = { ...m, elements: { ...m.elements, h1: { ...h1, ...deleted } } };
    expect(readLayoutPoints(gone, { levelId: "L1", anchors: true }).points.map(p => p.name)).toEqual(["T1-A1", "T1-A2"]);
    expect(readLayoutPoints(gone, { levelId: "L1", anchors: ["h1"] }).points).toEqual([]);
    const broken = { ...slab, placement: { ...slab.placement, holes: [[{ x: 5000, y: 3000 }]] } };
    for (const floor of [{ ...slab, ...deleted }, broken]) {
      const read = readLayoutPoints({ ...m, elements: { ...m.elements, slab: floor } }, { levelId: "L1", anchors: ["h1"] });
      expect(read.points).toEqual([]);
      expect(read.skipped).toHaveLength(1);
    }
  });

  it("takes only the named supports, and reports a level with none", () => {
    const m = supports();
    const read = readLayoutPoints(m, { levelId: "L1", anchors: ["t1", "eq-up"] });
    expect(read.points.map((p) => p.name)).toEqual(["T1-A1", "T1-A2"]);
    expect(read.skipped).toEqual(["eq-up is not in the model."]);
    expect(readLayoutPoints(m, { levelId: "L2", anchors: true })).toEqual({
      points: [], skipped: ["No support on Level 2 declares the run it carries, so there are no anchor points."],
    });
  });

  it("writes part and anchor points into the one point file and reads them back within 0.1 mm", () => {
    const m = withSite(supports(), [
      { type: "set_site_crs", crs: { crsCode: "EPSG:2283", linearUnit: "ftUS", gridScaleFactor: 0.99995, verticalDatum: "NAVD88" } },
      { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 3_000_000 * 304.8, northSouth: 1_000_000 * 304.8, elevation: 102 * 304.8 } },
      { type: "set_true_north", angleDeg: 30 },
    ]);
    const found = layoutBasisOf(m);
    if ("problem" in found) throw new Error(found.problem);
    const { points } = readLayoutPoints(m, { levelId: "L1", parts: ["eq-1"], anchors: true });
    const { bytes, row } = exportTo("layout-points-csv", {
      model: m, project: { id: "layout", name: "Layout" }, timeStamp: "2026-12-28T00:00:00Z", scope: { kind: "model" }, options: { points },
    });
    expect(row.counts).toMatchObject({ points: 4, part: 1, anchor: 3 });
    const rows = readLayoutPointsCsv(new TextDecoder().decode(bytes));
    expect(rows.map((r) => `${r.name}:${r.code}`)).toEqual(["AHU-1:part", "H1-A1:anchor", "T1-A1:anchor", "T1-A2:anchor"]);
    for (const [i, r] of rows.entries()) {
      const back = layoutPointFromSite(found.basis, r);
      const p = points[i]!;
      expect(Math.hypot(back.x - p.x, back.y - p.y, back.z - p.z)).toBeLessThan(0.1);
    }
    // Without anchor metadata on any support, the CSV keeps the original 5-column header.
    expect(new TextDecoder().decode(bytes).split("\r\n")[0]).toBe("name,northing,easting,elevation,code");
  });

  it("carries support anchor type and embedment into layout points and round-trips CSV with quoting", () => {
    const typedTrapeze = partTypeDefinitionSchema.parse({
      familyName: "Support",
      typeName: "trapeze-anchored",
      category: "generic",
      typeParams: [
        { name: "anchor_type", label: "Anchor type", kind: "text" },
        { name: "anchor_embedment", label: "Anchor embedment", kind: "length", unit: "mm", min: 0 },
      ],
      typeValues: { anchor_type: '3/8" drop-in, carbon steel', anchor_embedment: 50.8 },
      instanceParams: [],
      connectors: [],
      geometry: [{ kind: "box", center: [0, 0, 0], size: [900, 41, 41] }, rod(-400), rod(400)],
      symbol: [{ kind: "rect", center: [0, 0], size: [100, 100] }],
      tagFields: ["mark"],
      source: { kind: "builtin", libraryVersion: "test" },
    });
    const m = withSite(
      frame([
        { ...ver, id: asElementId("trapeze-anchored"), kind: "part_type", definition: typedTrapeze } as BimElement,
        clevis,
        part("t1", "trapeze-anchored", { x: 2000, y: 2000 }),
        part("h1", "clevis", { x: 5000, y: 3000 }),
        part("eq-1", "clevis", { x: 4000, y: 6000 }, { supportedRunId: undefined, offsetMm: 450, mark: "AHU-1" }),
      ]),
      [
        { type: "set_site_crs", crs: { crsCode: "EPSG:2283", linearUnit: "ftUS", gridScaleFactor: 0.99995, verticalDatum: "NAVD88" } },
        { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 3_000_000 * 304.8, northSouth: 1_000_000 * 304.8, elevation: 102 * 304.8 } },
      ],
    );
    const { points } = readLayoutPoints(m, { levelId: "L1", parts: ["eq-1"], anchors: true });
    expect(points.find((p) => p.name === "T1-A1")).toMatchObject({ anchorType: '3/8" drop-in, carbon steel', embedmentMm: 50.8 });
    expect(points.find((p) => p.name === "H1-A1")?.anchorType).toBeUndefined();
    expect(points.find((p) => p.name === "H1-A1")?.embedmentMm).toBeUndefined();
    expect(points.find((p) => p.name === "AHU-1")?.anchorType).toBeUndefined();

    const { bytes, row } = exportTo("layout-points-csv", {
      model: m, project: { id: "layout", name: "Layout" }, timeStamp: "2026-12-28T00:00:00Z", scope: { kind: "model" }, options: { points },
    });
    const text = new TextDecoder().decode(bytes);
    expect(text.split("\r\n")[0]).toBe("name,northing,easting,elevation,code,anchor_type,embedment_mm");
    expect(row.summary).toContain("anchor_type, embedment_mm");
    const parsed = readLayoutPointsCsv(text);
    expect(parsed.find((r) => r.name === "T1-A1")).toMatchObject({ code: "anchor", anchorType: '3/8" drop-in, carbon steel', embedmentMm: 50.8 });
    expect(parsed.find((r) => r.name === "T1-A2")).toMatchObject({ code: "anchor", anchorType: '3/8" drop-in, carbon steel', embedmentMm: 50.8 });
    expect(parsed.find((r) => r.name === "H1-A1")?.anchorType).toBeUndefined();
    expect(parsed.find((r) => r.name === "H1-A1")?.embedmentMm).toBeUndefined();
    expect(parsed.find((r) => r.name === "AHU-1")?.anchorType).toBeUndefined();

    // Invalid anchor metadata is refused cleanly.
    expect(() => exportTo("layout-points-csv", {
      model: m, project: { id: "layout", name: "Layout" }, timeStamp: "2026-12-28T00:00:00Z", scope: { kind: "model" },
      options: { points: [{ name: "BAD-1", code: "anchor", x: 0, y: 0, z: 0, embedmentMm: -10 }] },
    })).toThrow(/embedmentMm must be a finite length greater than zero/);
    expect(() => exportTo("layout-points-csv", {
      model: m, project: { id: "layout", name: "Layout" }, timeStamp: "2026-12-28T00:00:00Z", scope: { kind: "model" },
      options: { points: [{ name: "BAD-2", code: "anchor", x: 0, y: 0, z: 0, anchorType: "line1\nline2" }] },
    })).toThrow(/anchorType must be 1 to 80 characters without line breaks/);
  });
});
