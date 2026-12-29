/**
 * SPDX-License-Identifier: Apache-2.0
 *
 * Script-level tests for `building.spaceBoundaries` and `building.envelopeAudit` (#304).
 */
import { DEFAULT_SETTINGS, executeCommand, asElementId, asRevision, SITE_LOCATION_FEATURE, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, runScript, sliceModel, units, type BuildingSpaceBoundariesReport, type EnvelopeAuditReport, type ScriptReport } from "../src";

function buildTestEnvelopeModel(): ModelState {
  let model: ModelState = { modelId: "m-envelope-script", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const apply = (cmd: Parameters<typeof executeCommand>[1]) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(res.error.message);
    model = res.model;
  };
  apply({ type: "create_level", levelId: asElementId("L1"), name: "Level 1", elevationMm: 0 });
  apply({ type: "create_level", levelId: asElementId("L2"), name: "Level 2", elevationMm: 3600 });

  // Rectangular room with exterior walls and a window carrying a legacy text U-value
  apply({
    type: "create_elements",
    idPrefix: "w",
    levelId: asElementId("L1"),
    kind: "wall",
    points: [
      { x: 0, y: 0 },
      { x: 6000, y: 0 },
      { x: 6000, y: 4000 },
      { x: 0, y: 4000 },
    ],
    closed: true,
    size: { thicknessMm: 200, heightMm: 3000 },
  });
  apply({
    type: "place_space_in_walls",
    spaceId: asElementId("sp-101"),
    levelId: asElementId("L1"),
    seed: { x: 3000, y: 2000 },
    number: "101",
    name: "OFFICE",
  });
  apply({
    type: "create_hosted",
    elementId: asElementId("win-1"),
    kind: "opening",
    openingType: "window",
    hostId: asElementId("w-1"),
    s: 3000,
    side: 1,
    size: { widthMm: 2000, heightMm: 1500 },
    values: { "thermal.u_value": "U-0.28", "thermal.shgc": 0.36 },
  });

  // L-shaped non-convex space (mirroring Showcase sp-104 DESIGN STUDIO geometry)
  const FT = 304.8;
  apply({
    type: "create_space",
    spaces: [
      {
        spaceId: asElementId("sp-104"),
        levelId: asElementId("L1"),
        number: "104",
        name: "DESIGN STUDIO",
        outline: [
          { x: 36 * FT, y: 0 },
          { x: 60 * FT, y: 0 },
          { x: 60 * FT, y: 20.5 * FT },
          { x: 47 * FT, y: 20.5 * FT },
          { x: 47 * FT, y: 36 * FT },
          { x: 36 * FT, y: 36 * FT },
        ],
      },
    ],
  });

  return model;
}

describe("building.spaceBoundaries and building.envelopeAudit (#304)", () => {
  it("reads a clerestory upstairs and reports the absolute elevations of a separate window between stories", async () => {
    const { mm } = units;
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const ground = building.level(ctx, { name: "Ground", elevation: mm(20_000) });
        const upper = building.level(ctx, { name: "Upper", elevation: mm(23_000) });
        const outline = [at(0, 0), at(6000, 0), at(6000, 4000), at(0, 4000)];
        const wall = building.wall(ctx, { level: ground, from: at(0, 0), to: at(6000, 0), height: mm(6000) });
        building.space(ctx, { number: "1", name: "Below", level: ground, outline, ceilingHeight: mm(2100) });
        const above = building.space(ctx, { number: "2", name: "Above", level: upper, outline, ceilingHeight: mm(3000) });
        building.window(ctx, { id: "high", wall, along: mm(2000), width: mm(1200), height: mm(1000), sill: mm(3900) });
        building.window(ctx, { id: "between", wall, along: mm(4000), width: mm(1000), height: mm(500), sill: mm(2200) });
        const room = building.spaceBoundaries(ctx, above);
        ctx.report("above", "windowAreaM2" in room ? room.windowAreaM2 : null);
        ctx.report("issues", building.envelopeAudit(ctx).openingGeometryIssues);
      },
    });
    const model: ModelState = { modelId: "clerestory", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const out = await withUpgradePolicy(() => true, () => runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "clerestory",
    }));
    expect(out.report?.[0]?.value).toBeCloseTo(1.2);
    expect(out.report?.[1]?.value).toEqual([expect.objectContaining({
      elementId: "between", withinHostBounds: false,
      elevations: { sillMm: 22_200, headMm: 22_700, bottomMm: 20_000, topMm: 22_100, separated: true },
    })]);
  });

  it("extracts watertight 3D boundaries, WWR, reflex corners, and legacy text U-values via script helpers", async () => {
    const model = buildTestEnvelopeModel();
    const script = defineScript({
      kind: "layout",
      reads: {
        levels: true,
        kinds: ["space", "wall", "slab", "opening"],
      },
      parameters: {},
      run(ctx) {
        const one = building.spaceBoundaries(ctx, "sp-101");
        const all = building.spaceBoundaries(ctx) as BuildingSpaceBoundariesReport;
        const audit = building.envelopeAudit(ctx);
        ctx.report("one", one);
        ctx.report("allTotals", all.totals);
        ctx.report("audit", audit);
        ctx.report("unitRef", units.ft(10));
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], [SITE_LOCATION_FEATURE]),
      values: {},
      scriptHash: "test-304-script",
    });

    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const byLabel = (label: string) => out.report?.find((r: ScriptReport) => r.label === label)?.value;

    const allTotals = byLabel("allTotals") as BuildingSpaceBoundariesReport["totals"];
    const audit = byLabel("audit") as EnvelopeAuditReport;

    expect(allTotals.spaceCount).toBe(2);
    expect(allTotals.watertightCount).toBe(2);
    expect(allTotals.nonConvexCount).toBe(1);
    expect(allTotals.windowAreaM2).toBeCloseTo(3.0, 2);
    expect(allTotals.wwr).toBeGreaterThan(0);

    // Non-convex L-shaped DESIGN STUDIO flagged with 1 reflex corner (270°)
    expect(audit.nonConvexSpaces).toHaveLength(1);
    expect(audit.nonConvexSpaces[0]?.spaceId).toBe("sp-104");
    expect(audit.nonConvexSpaces[0]?.reflexVertices).toHaveLength(1);
    expect(audit.nonConvexSpaces[0]?.reflexVertices[0]?.interiorAngleDeg).toBeCloseTo(270, 1);

    // Legacy text glazing U-value ("U-0.28") surfaced & converted to SI W/(m²·K)
    expect(audit.legacyThermalValues).toHaveLength(1);
    expect(audit.legacyThermalValues[0]?.elementId).toBe("win-1");
    expect(audit.legacyThermalValues[0]?.originalText).toBe("U-0.28");
    expect(audit.legacyThermalValues[0]?.parsedNumericSi).toBeCloseTo(1.5899, 2);
  });
});
