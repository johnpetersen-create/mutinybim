/** @jest-environment node */
import {
  anchorPointsFieldPath,
  isResolvableFieldPath,
  resolveField,
  parseFieldTemplate,
  anchorPointLines,
  asElementId,
  DEFAULT_SETTINGS,
  executeCommand,
  partTypeDefinitionSchema,
  renderFieldBlock,
  supportAnchorPoints,
  withUpgradePolicy,
  type BimElement,
  type ModelState,
} from "../src";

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

const seg = (id: string, x1: number, x2: number, y: number, extra: Record<string, unknown> = {}): BimElement => ({
  ...part("Level 1"),
  id: asElementId(id),
  kind: "run_segment",
  domain: "pipe",
  systemId: asElementId("sys-1"),
  levelId: asElementId("L1"),
  start: { x: x1, y, z: 2800 },
  end: { x: x2, y, z: 2800 },
  size: { shape: "pipe", nominalMm: 100, material: "copper" },
  links: {},
  branches: [],
  flow: 0,
  ...extra,
} as unknown as BimElement);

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

  it("carries anchorType and embedmentMm from support type or instance values without guessing when absent", () => {
    const typedDef = partTypeDefinitionSchema.parse({
      familyName: "Support", typeName: "drop-in", category: "generic",
      typeParams: [
        { name: "anchor_type", label: "Anchor type", kind: "text" },
        { name: "anchor_embedment", label: "Anchor embedment", kind: "length", unit: "mm", min: 0 },
      ],
      typeValues: { anchor_type: "3/8 in. drop-in", anchor_embedment: 50.8 },
      instanceParams: [
        { name: "anchor_type", label: "Anchor type", kind: "text" },
        { name: "anchor_embedment", label: "Anchor embedment", kind: "length", unit: "mm", min: 0 },
      ],
      connectors: [],
      geometry: [{ kind: "box", center: [0, 0, 0], size: [900, 41, 41] }, rod(-400), rod(400)],
      symbol: [{ kind: "rect", center: [0, 0], size: [100, 100] }],
      tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    });
    const typed = { ...ver, id: asElementId("drop-in"), kind: "part_type", definition: typedDef } as BimElement;
    const m = frame([
      typed, hangerType,
      support("t-type", "drop-in", { x: 2000, y: 2000 }),
      support("t-inst", "drop-in", { x: 3500, y: 2000 }, { values: { anchor_type: "wedge 1/2 in.", anchor_embedment: 76.2 } }),
      support("h-bare", "clevis", { x: 5000, y: 2000 }),
      support("h-alias", "clevis", { x: 6000, y: 2000 }, { values: { anchorType: "screw anchor", anchor_embedment_mm: 64 } }),
    ]);
    const set = supportAnchorPoints(m);
    const byId = new Map(set.points.map((p) => [p.id, p]));
    expect(byId.get("t-type#1")).toMatchObject({ anchorType: "3/8 in. drop-in", embedmentMm: 50.8, hostSlabThicknessMm: 200, flags: [] });
    expect(byId.get("t-type#2")).toMatchObject({ anchorType: "3/8 in. drop-in", embedmentMm: 50.8, hostSlabThicknessMm: 200, flags: [] });
    expect(byId.get("t-inst#1")).toMatchObject({ anchorType: "wedge 1/2 in.", embedmentMm: 76.2, flags: [] });
    expect(byId.get("h-alias#1")).toMatchObject({ anchorType: "screw anchor", embedmentMm: 64, flags: [] });
    // Missing metadata stays omitted, never guessed or defaulted.
    expect(byId.get("h-bare#1")?.anchorType).toBeUndefined();
    expect(byId.get("h-bare#1")?.embedmentMm).toBeUndefined();
    expect(byId.get("h-bare#1")?.embedmentWarning).toBeUndefined();
    expect(byId.get("h-bare#1")?.flags).toEqual([]);
  });

  it("flags over_embedment geometrically against host slab thickness and minSlabCoverMm, including thickened edges", () => {
    const thick = {
      ...part("Level 2"), id: asElementId("slab"), kind: "slab", thickness: 200,
      outline: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 10_000 }, { x: 0, y: 10_000 }],
      placement: { kind: "area", levelId: "L2", offsetMm: 0, vertical: "top", outline: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 10_000 }, { x: 0, y: 10_000 }] },
      edgeThickenings: [{ id: "te1", run: { from: { x: 0, y: 0 }, to: { x: 10_000, y: 0 }, ordinal: 0, edgeCount: 1, vertexCount: 4 }, widthMm: 600, depthMm: 400, profile: "tapered", bottomWidthMm: 400 }],
    } as unknown as BimElement;
    const base = frame([
      hangerType,
      support("ok", "clevis", { x: 3000, y: 2000 }, { values: { anchor_embedment: 150 } }),
      support("thru", "clevis", { x: 4000, y: 2000 }, { values: { anchor_embedment: 200 } }),
      support("deep", "clevis", { x: 5000, y: 2000 }, { values: { anchor_embedment: 250 } }),
      // Under thickened edge (200 + 400 = 600 mm thick): 250 mm embedment fits geometrically.
      support("in-thick", "clevis", { x: 5000, y: 300 }, { values: { anchor_embedment: 250 } }),
      // Under the beam (y = 5000): lands on beam, not flagged over_embedment against slab thickness.
      support("on-bm", "clevis", { x: 3000, y: 5050 }, { values: { anchor_embedment: 250 } }),
    ]);
    const m: ModelState = { ...base, elements: { ...base.elements, slab: thick } };
    const defaultCheck = supportAnchorPoints(m);
    const byId = new Map(defaultCheck.points.map((p) => [p.id, p]));
    expect(byId.get("ok#1")?.flags).toEqual([]);
    expect(byId.get("ok#1")?.embedmentWarning).toBeUndefined();
    expect(byId.get("thru#1")?.flags).toContain("over_embedment");
    expect(byId.get("thru#1")?.embedmentWarning).toMatch(/Geometric slab-thickness check only, not anchor capacity design/);
    expect(byId.get("deep#1")?.flags).toContain("over_embedment");
    expect(byId.get("in-thick#1")).toMatchObject({ hostSlabThicknessMm: 600, flags: [] });
    expect(byId.get("on-bm#1")).toMatchObject({ beamId: "bm", flags: ["on_beam"] });

    // Caller-supplied minSlabCoverMm: 200 - 150 = 50 mm remaining < 75 mm cover check.
    const coverCheck = supportAnchorPoints(m, { minSlabCoverMm: 75 });
    const okWithCover = coverCheck.points.find((p) => p.id === "ok#1");
    expect(okWithCover?.flags).toContain("over_embedment");
    expect(okWithCover?.embedmentWarning).toMatch(/cover check.*Geometric slab-thickness check only, not anchor capacity design/);

    expect(() => supportAnchorPoints(m, { minSlabCoverMm: -10 })).toThrow(RangeError);
  });

  it("redraws the live anchor block when anchor type or embedment changes on the support type", () => {
    const typedDef = partTypeDefinitionSchema.parse({
      familyName: "Support", typeName: "live-trapeze", category: "generic",
      typeParams: [
        { name: "anchor_type", label: "Anchor type", kind: "text" },
        { name: "anchor_embedment", label: "Anchor embedment", kind: "length", unit: "mm", min: 0 },
      ],
      typeValues: {},
      instanceParams: [],
      connectors: [],
      geometry: [{ kind: "box", center: [0, 0, 0], size: [80, 80, 40] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [100, 100] }],
      tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    });
    const m = frame([
      { ...ver, id: asElementId("live-trapeze"), kind: "part_type", definition: typedDef } as BimElement,
      support("h1", "live-trapeze", { x: 2000, y: 2000 }),
    ]);
    const before = resolveField(m.elements, "h1", anchorPointsFieldPath()).text;
    expect(before).not.toContain("embedment");
    expect(before).toContain("clear");

    const updated = withUpgradePolicy(() => true, () => executeCommand(m, {
      type: "set_parameters", id: "live-trapeze", scope: "type", values: { anchor_type: "3/8 in. wedge", anchor_embedment: 175 },
    }));
    if (!updated.ok) throw new Error(updated.error.message);

    const after = resolveField(updated.model.elements, "h1", anchorPointsFieldPath()).text;
    expect(after).toContain("anchor 3/8 in. wedge");
    expect(after).toContain("embedment");
    expect(after).toContain("clear");

    const withCoverPath = anchorPointsFieldPath(150, 150, 50);
    expect(parseFieldTemplate(`{${withCoverPath}}`).ok).toBe(true);
    expect(isResolvableFieldPath(withCoverPath)).toBe(true);
    const overText = resolveField(updated.model.elements, "h1", withCoverPath).text;
    expect(overText).toContain("OVER EMBEDMENT");
    expect(overText).toContain("geometric check only");

    // Field block dependency list includes the part type, so editing type values redraws the block.
    const deps = renderFieldBlock(updated.model, { title: "H1", subjectId: asElementId("h1"), template: `{${withCoverPath}}` }).dependsOn;
    expect(deps).toEqual(expect.arrayContaining(["h1", "live-trapeze", "slab"]));
  });

  it("measures support spacing along carried runs, flags overMaxSpacing against caller limits, and refuses non-positive limits", () => {
    const m = frame([
      hangerType,
      seg("run-a", 1000, 9000, 2000), // 8000 mm long
      seg("run-b", 1000, 7000, 3500), // 6000 mm long, zero supports
      // Placed out of order along run-a: stations 1000, 5500, 7000 -> gaps 4500, 1500; endGaps start 1000, end 1000.
      support("h3", "clevis", { x: 8000, y: 2000 }, { supportedRunId: asElementId("run-a") }),
      support("h1", "clevis", { x: 2000, y: 2000 }, { supportedRunId: asElementId("run-a") }),
      support("h2", "clevis", { x: 6500, y: 2000 }, { supportedRunId: asElementId("run-a") }),
    ]);

    // Without maxSpacing, measures stations/gaps without flagging against any default code table.
    const unflagged = supportAnchorPoints(m);
    expect(unflagged.runSpacing).toHaveLength(1);
    expect(unflagged.runSpacing[0]).toMatchObject({
      segmentId: "run-a",
      segmentLengthMm: 8000,
      supportCount: 3,
      maxGapMm: 4500,
      endGaps: { startMm: 1000, endMm: 1000 },
      overMaxSpacing: [],
    });
    expect(unflagged.runSpacing[0]?.supports.map((s) => [s.supportId, s.stationMm])).toEqual([
      ["h1", 1000], ["h2", 5500], ["h3", 7000],
    ]);
    expect(unflagged.runSpacing[0]?.maxSpacingMm).toBeUndefined();

    // With caller-supplied maxSpacingMm: 3000 -> flags the 4500 mm interior gap.
    const checked = supportAnchorPoints(m, { maxSpacingMm: 3000 });
    expect(checked.runSpacing[0]?.overMaxSpacing).toEqual([
      expect.objectContaining({ kind: "between_supports", supportIds: ["h1", "h2"], distanceMm: 4500, limitMm: 3000 }),
    ]);

    // Tighter maxEndDistanceMm flags both 1000 mm end gaps while interior 4500 mm passes 5000 mm maxSpacingMm.
    const endChecked = supportAnchorPoints(m, { maxSpacingMm: 5000, maxEndDistanceMm: 600 });
    expect(endChecked.runSpacing[0]?.overMaxSpacing.map((f) => [f.kind, f.supportIds, f.distanceMm, f.limitMm])).toEqual([
      ["from_start", ["h1"], 1000, 600],
      ["from_end", ["h3"], 1000, 600],
    ]);

    // Per-run override maxSpacingByRunMm overrides maxSpacingMm and also catches unsupported run-b.
    const perRun = supportAnchorPoints(m, { maxSpacingMm: 3000, maxSpacingByRunMm: { "run-a": 4500, "run-b": 2500 } });
    expect(perRun.runSpacing.find((r) => r.segmentId === "run-a")?.overMaxSpacing).toEqual([]);
    expect(perRun.runSpacing.find((r) => r.segmentId === "run-b")).toMatchObject({
      segmentId: "run-b",
      supportCount: 0,
      maxGapMm: null,
      endGaps: null,
      overMaxSpacing: [expect.objectContaining({ kind: "no_supports", supportIds: [], distanceMm: 6000, limitMm: 2500 })],
    });

    // Invalid non-positive limits are refused cleanly.
    expect(() => supportAnchorPoints(m, { maxSpacingMm: 0 })).toThrow(RangeError);
    expect(() => supportAnchorPoints(m, { maxSpacingMm: -100 })).toThrow(RangeError);
    expect(() => supportAnchorPoints(m, { maxSpacingMm: Number.NaN })).toThrow(RangeError);
    expect(() => supportAnchorPoints(m, { maxEndDistanceMm: 0 })).toThrow(RangeError);
    expect(() => supportAnchorPoints(m, { maxSpacingByRunMm: { "run-a": -50 } })).toThrow(RangeError);
  });

  describe("runs with no supports", () => {
    const onRun = (id: string, run: string, x: number, extra: Record<string, unknown> = {}) =>
      support(id, "clevis", { x, y: 2000 }, { supportedRunId: asElementId(run), ...extra });
    const carried = [hangerType, seg("run-a", 1000, 9000, 2000), onRun("h1", "run-a", 3000), onRun("h2", "run-a", 7000)];

    it("counts them as not checked under a limit, with no new findings, and says nothing without one", () => {
      const m = frame([...carried, seg("bare-short", 0, 500, 3000), seg("bare-long", 0, 9000, 4000), seg("bare-duct", 0, 6000, 6000, { domain: "duct" })]);
      for (const limit of [{ maxSpacingMm: 5000 }, { maxEndDistanceMm: 2500 }, { maxSpacingMm: 5000, maxEndDistanceMm: 2500 }]) {
        const read = supportAnchorPoints(m, limit);
        expect(read.runsNotChecked).toEqual({ count: 3, runIds: ["bare-long", "bare-duct", "bare-short"] });
        expect(read.runSpacing.map((r) => [r.segmentId, r.overMaxSpacing])).toEqual([["run-a", []]]);
      }
      expect(supportAnchorPoints(m)).not.toHaveProperty("runsNotChecked");
      expect(supportAnchorPoints(m, { maxSpacingByRunMm: { "run-a": 5000 } })).not.toHaveProperty("runsNotChecked");
    });

    it("stays quiet when every run is carried, also by a support this read leaves out", () => {
      expect(supportAnchorPoints(frame(carried), { maxSpacingMm: 5000 }).runsNotChecked).toEqual({ count: 0, runIds: [] });
      const other = frame([...carried, seg("run-c", 0, 8000, 2000), onRun("h9", "run-c", 4000, { levelId: asElementId("L2"), offsetMm: 0 })]);
      expect(supportAnchorPoints(other, { maxSpacingMm: 5000, supportIds: ["h1"] }).runsNotChecked).toEqual({ count: 0, runIds: [] });
      expect(supportAnchorPoints(other, { maxSpacingMm: 5000, levelIds: ["L1"] }).runsNotChecked).toEqual({ count: 0, runIds: [] });
    });

    it("names ten at most, longest first, on the levels asked for, and doesn't count a planned hanger as a support", () => {
      const many = Array.from({ length: 14 }, (_, i) => seg(`bare-${String(i).padStart(2, "0")}`, 0, 1000 + 100 * i, 3000));
      const upstairs = seg("up", 0, 9000, 3000, { levelId: asElementId("L2") });
      const m = frame([...carried, ...many, upstairs]);
      const level1 = supportAnchorPoints(m, { maxSpacingMm: 5000, levelIds: ["L1"] }).runsNotChecked;
      expect(level1?.count).toBe(14);
      expect(level1?.runIds).toEqual(["13", "12", "11", "10", "09", "08", "07", "06", "05", "04"].map((n) => `bare-${n}`));
      expect(supportAnchorPoints(m, { maxSpacingMm: 5000 }).runsNotChecked).toMatchObject({ count: 15, runIds: expect.arrayContaining(["up"]) });
      const planned = frame([hangerType, seg("run-p", 0, 6000, 2000), onRun("hp", "run-p", 3000, { planned: { reason: "not placed" } })]);
      expect(supportAnchorPoints(planned, { maxSpacingMm: 5000 }).runsNotChecked).toEqual({ count: 1, runIds: ["run-p"] });
    });

    it("keeps full findings for a run the caller names, and checks its ends", () => {
      const m = frame([...carried, seg("named", 0, 4000, 3000), seg("other", 0, 4000, 4000)]);
      const read = (maxEndDistanceMm: number | undefined, spacing: number) => {
        const set = supportAnchorPoints(m, { maxSpacingMm: 5000, maxSpacingByRunMm: { named: spacing }, ...(maxEndDistanceMm !== undefined ? { maxEndDistanceMm } : {}) });
        expect(set.runsNotChecked).toEqual({ count: 1, runIds: ["other"] });
        return set.runSpacing.find((r) => r.segmentId === "named")?.overMaxSpacing.map((f) => [f.kind, f.supportIds, f.distanceMm, f.limitMm]);
      };
      expect(read(600, 5000)).toEqual([["no_supports", [], 4000, 600]]);
      expect(read(600, 3000)).toEqual([["no_supports", [], 4000, 3000], ["no_supports", [], 4000, 600]]);
      expect(read(undefined, 3000)).toEqual([["no_supports", [], 4000, 3000]]);
      expect(read(4000, 4000)).toEqual([]);
      // run-a has hangers that this read leaves out, so nothing new is claimed about its ends.
      const partial = supportAnchorPoints(m, { supportIds: [], maxSpacingByRunMm: { "run-a": 9000 }, maxEndDistanceMm: 600 });
      expect(partial.runSpacing.find((r) => r.segmentId === "run-a")?.overMaxSpacing).toEqual([]);
      // A short named limit without a global end-distance limit must also
      // distinguish omitted supports from a genuinely unsupported run.
      const filtered = supportAnchorPoints(m, { supportIds: [], maxSpacingByRunMm: { "run-a": 1000 } });
      expect(filtered.runSpacing[0]).toMatchObject({ segmentId: "run-a", supportsFilteredOut: true, overMaxSpacing: [] });
    });
  });
});
