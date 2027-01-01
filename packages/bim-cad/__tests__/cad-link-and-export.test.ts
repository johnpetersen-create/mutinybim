/**
 * @jest-environment node
 */
import { createHash } from "node:crypto";
import { ACadVersion, BlockRecord, CadDocument, DwgWriter, DxfWriter, Insert, Line, XYZ } from "@node-projects/acad-ts";
import {
  asElementId,
  levelOf,
  asRevision,
  buildSheetSceneFor,
  buildViewScene,
  checkUnderlayAlignment,
  compareUnderlayLinework,
  DEFAULT_SETTINGS,
  executeCommand,
  reviewUnderlayOpeningImpacts,
  resolveUnderlayFrame,
  underlayVectorsOf,
  underlayWorldGeometry,
  withUpgradePolicy,
  type Command,
  type DrawingUnderlay,
  type ModelState,
} from "@permitzip/bim-kernel";
import { exportTargetDeterminismProblem, exportTo } from "@permitzip/bim-kernel/formats";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildVectorUnderlayBatches } from "@permitzip/bim-viewer-3d";
import { exportDwg, exportDxf, extractPdfVectorsFromOps, parseCadFile } from "../src";

installFirstPartyAddOns();

const FT = 304.8;
const STAMP = "2026-12-05T12:00:00.000Z";

function runAll(base: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let m = base;
    for (const cmd of commands) {
      const res = executeCommand(m, cmd);
      if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.message}`);
      m = { ...res.model, revision: asRevision(m.revision + 1) };
    }
    return m;
  });
}

function sampleBuilding(): ModelState {
  const m: ModelState = { modelId: "cad-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return runAll(m, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: Math.round(12 * FT) },
    { type: "create_element", elementId: "w-south", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 24 * FT, y: 0 } }, size: { thicknessMm: 200, heightMm: 12 * FT } },
    { type: "create_element", elementId: "w-east", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 24 * FT, y: 0 }, end: { x: 24 * FT, y: 16 * FT } }, size: { thicknessMm: 200, heightMm: 12 * FT } },
    { type: "create_element", elementId: "w-north", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 24 * FT, y: 16 * FT }, end: { x: 0, y: 16 * FT } }, size: { thicknessMm: 200, heightMm: 12 * FT } },
    { type: "create_element", elementId: "w-west", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 16 * FT }, end: { x: 0, y: 0 } }, size: { thicknessMm: 200, heightMm: 12 * FT } },
    { type: "create_element", elementId: "rp-axis", kind: "reference_plane", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 8 * FT }, end: { x: 24 * FT, y: 8 * FT } }, label: "Centerline Axis" },
    { type: "create_view", viewId: "v-plan", name: "Level 1 Plan", viewType: "floor_plan", props: { level: "L1", scale: 48 } },
    {
      type: "create_view",
      viewId: "v-sec",
      name: "Building Section A-A",
      viewType: "section",
      props: {
        scale: 48,
        section: { start: { x: -2 * FT, y: 8 * FT }, end: { x: 26 * FT, y: 8 * FT }, direction: 1, depthMm: 10 * FT },
      },
    },
    { type: "create_sheet", sheetId: "sheet-a1", number: "A-101", name: "PLAN & SECTION" },
    { type: "place_viewport", viewportId: "vp-plan", sheetId: "sheet-a1", viewId: "v-plan", center: { x: 260, y: 260 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-sec", sheetId: "sheet-a1", viewId: "v-sec", center: { x: 640, y: 260 }, scale: 48 },
  ]);
}

describe("@permitzip/bim-cad: DWG/DXF export, 3D plane CAD/PDF linking, and alignment", () => {
  it.each(["dwg", "dxf"] as const)("reports unopened external declarations in a %s without dropping local geometry", (format) => {
    const doc = new CadDocument(ACadVersion.AC1018);
    const attach = new BlockRecord("ExternalGrid", "lookup-elsewhere/structure.dwg");
    const overlay = new BlockRecord("ExternalLevels", "lookup-elsewhere/levels.dwg", true);
    const local = new BlockRecord("LocalWall");
    const line = new Line();
    line.startPoint = new XYZ(0, 0, 0);
    line.endPoint = new XYZ(30, 0, 0);
    local.entities.add(line);
    doc.blockRecords?.addRange([attach, overlay, local]);
    doc.entities?.add(new Insert(attach));
    doc.entities?.add(new Insert(attach));
    doc.entities?.add(new Insert(overlay));
    doc.entities?.add(new Insert(local));
    const chunks: string[] = [];
    if (format === "dxf") DxfWriter.writeToStream({ write: (chunk: string) => { chunks.push(chunk); } }, doc, false);
    const bytes = format === "dwg" ? DwgWriter.writeToBuffer(doc) : new TextEncoder().encode(chunks.join(""));
    const parsed = parseCadFile(bytes, { format });
    expect(parsed.vectors.externalDrawingCount).toBe(2);
    expect(parsed.vectors.segments).toHaveLength(1);
    expect(parsed.warnings.join(" ")).toContain("Referenced files were not opened.");
    expect(JSON.stringify(parsed)).not.toContain("lookup-elsewhere");
    const linked = runAll(sampleBuilding(), [{
      type: "place_underlay",
      underlayId: "coverage",
      levelId: "L1",
      source: { format, provider: "local.cad", ref: `coverage.${format}`, name: `Coverage.${format}` },
      calibration: { method: "cad_units", unit: "mm" },
      vectors: parsed.vectors,
    }]);
    const reopened = JSON.parse(JSON.stringify(linked)) as ModelState;
    const coverage = reopened.elements.coverage as DrawingUnderlay;
    expect(underlayVectorsOf(reopened.elements, coverage)?.externalDrawingCount).toBe(2);
  });

  function drawing(lines: readonly (readonly [number, number, number, number, number?])[]) {
    const doc = new CadDocument(ACadVersion.AC1018);
    for (const [x1, y1, x2, y2, z = 0] of lines) {
      const line = new Line();
      line.startPoint = new XYZ(x1, y1, z);
      line.endPoint = new XYZ(x2, y2, z);
      doc.entities?.add(line);
    }
    const chunks: string[] = [];
    DxfWriter.writeToStream({ write: (chunk: string) => { chunks.push(chunk); } }, doc, false);
    return parseCadFile(new TextEncoder().encode(chunks.join("")), { format: "dxf" }).vectors;
  }

  it("reloads the same underlay without moving it and refuses stale, incomplete or rescaled revisions", () => {
    const expectedDigest = "sha256:" + "a".repeat(64);
    const source = { provider: "model.files", ref: "first", format: "dxf" as const, name: "Grid.dxf", sourceFileDigest: expectedDigest };
    const before = runAll(sampleBuilding(), [{
      type: "place_underlay", underlayId: "grid", levelId: "L1", source, locked: true,
      calibration: { method: "cad_units", unit: "mm" }, modelAt: { x: 350, y: 410 },
      vectors: { ...drawing([[0, 0, 900, 0]]), cadUnit: "mm" },
    }]);
    const vectors = { ...drawing([[0, 0, 1250, 0]]), cadUnit: "mm" as const };
    const replacement = { ...source, expectedDigest, ref: "second", sourceFileDigest: "sha256:" + "b".repeat(64) };
    const command = { type: "edit_underlay" as const, underlayId: "grid", vectors, replacement };
    const after = runAll(before, [command]);
    const original = before.elements.grid;
    if (original?.kind !== "drawing_underlay") throw new Error("Expected a linked drawing");
    const updated = after.elements.grid;
    if (updated?.kind !== "drawing_underlay") throw new Error("Expected reloaded drawing");
    expect(updated).toMatchObject({
      source: { ref: "second", sourceFileDigest: replacement.sourceFileDigest },
      locked: true, calibration: original.calibration,
    });
    expect(underlayVectorsOf(after.elements, updated)).toEqual(vectors);
    expect(() => runAll(after, [command])).toThrow(/current original/);
    expect(() => runAll(before, [{ ...command, vectors: undefined }])).toThrow(/replacement vectors/);
    expect(() => runAll(before, [{ ...command, vectors: { ...vectors, cadUnit: "ft" } }])).toThrow(/units/);
    expect(() => runAll(before, [{ ...command, vectors: { ...vectors, segments: [[0, 0, 0, 0, 0]] } }])).toThrow(/linework/);
    expect(() => runAll(before, [{ ...command, vectors: { ...vectors, segments: [[0, 0, 100, 0, vectors.layers.length]] } }])).toThrow(/missing layer/);
    const vertical = runAll(before, [{ ...command, vectors: { ...vectors, segments: [], segments3d: [[0, 0, 0, 0, 0, 500, 0]] } }]);
    expect(vertical.elements.grid).toHaveProperty("source.ref", "second");
    expect(before.elements.grid).toMatchObject({ source });
    expect(underlayVectorsOf(before.elements, original)).toEqual(underlayVectorsOf(before.elements, before.elements.grid as DrawingUnderlay));
  });

  it("compares two parsed DXF issues in the model plane, preserves duplicates and does not apply an edit", () => {
    const before = drawing([[0, 0, 900, 0], [0, 2000, 1200, 2000], [0, 2000, 1200, 2000]]);
    const after = drawing([[100, 0, 1000, 0], [1200, 2000, 0, 2000]]);
    const commands = (["prior", "next", "other"] as const).map((id, i): Command => ({
      type: "place_underlay",
      underlayId: id,
      levelId: id === "other" ? "L2" : "L1",
      source: { format: "dxf", provider: "local.cad", ref: `${id}.dxf`, name: `A-101 Rev ${i + 1}.dxf` },
      calibration: { method: "cad_units", unit: "mm" },
      vectors: id === "prior" ? before : after,
    }));
    const placed = runAll(sampleBuilding(), [...commands, { type: "edit_underlay", underlayId: "prior", hidden: true }]);
    const persisted = JSON.stringify(placed);
    const report = compareUnderlayLinework(placed, "prior", "next", 1);
    expect(report).toMatchObject({
      modelRevision: placed.revision,
      before: { underlayId: "prior", sourceName: "A-101 Rev 1.dxf" },
      after: { underlayId: "next", sourceName: "A-101 Rev 2.dxf" },
      scope: "stored_segments_only",
      unchanged: 1,
      addedCount: 1,
      removedCount: 2,
      added: [{ startMm: { x: 100, y: 0, z: 0 }, endMm: { x: 1000, y: 0, z: 0 }, count: 1 }],
      truncated: false,
    });
    expect(compareUnderlayLinework(placed, "prior", "next", 1, 1)).toMatchObject({ removedCount: 2, truncated: true });
    expect(() => compareUnderlayLinework(placed, "prior", "other", 1)).toThrow("different planes");
    expect(() => compareUnderlayLinework(placed, "prior", "next", 0)).toThrow("positive comparison grid");
    expect(JSON.stringify(placed)).toBe(persisted);
  });

  it("reports all changed DXF occurrences crossing explicitly selected saved opening footprints, not geometry on other elevations", () => {
    const east = 24 * FT;
    const before = drawing([
      [-9999, 0, -9000, 0], [0, 60, 2200, 60], [4300, -50, 4600, -50],
      [east - 30, 500, east - 30, 2400],
    ]);
    const after = drawing([
      [-9999, 1, -9000, 1], [0, 80, 2200, 80], [2200, 80, 0, 80], [4300, -50, 4600, -50],
      [4200, 0, 4700, 0, 10], [1700, 120, 1800, 125],
      [east + 30, 500, east + 30, 2400],
    ]);
    const place = (id: string, vectors: typeof before, levelId = "L1"): Command => ({
      type: "place_underlay", underlayId: id, levelId,
      source: { format: "dxf", provider: "local.cad", ref: `${id}.dxf`, name: `${id}.dxf` },
      calibration: { method: "cad_units", unit: "mm" }, vectors,
    });
    const wallOpening = (id: string, s: number, hostId = "w-south"): Command => ({
      type: "create_hosted", elementId: id, kind: "opening", openingType: "door", hostId, s, side: 1,
      size: { widthMm: 900, heightMm: 2100 },
    });
    const model = runAll(sampleBuilding(), [
      wallOpening("selected", 1500), wallOpening("unaffected", 4500), wallOpening("turned", 1500, "w-east"),
      place("prior", before), place("revised", after), place("higher", after, "L2"),
    ]);
    const frozen = JSON.stringify(model);
    const report = reviewUnderlayOpeningImpacts(model, "prior", "revised", ["unaffected", "turned", "selected"], 1);
    expect(report).toMatchObject({
      modelRevision: model.revision, levelId: "L1", scope: "plan_footprint_contact_only",
      before: { underlayId: "prior", version: model.elements.prior?.version },
      after: { underlayId: "revised", version: model.elements.revised?.version },
      checkedOpeningIds: ["selected", "turned", "unaffected"],
      affected: [
        { openingId: "selected", hostWallId: "w-south", addedOccurrences: 2, removedOccurrences: 1, addedExample: { count: 2 } },
        { openingId: "turned", hostWallId: "w-east", addedOccurrences: 1, removedOccurrences: 1 },
      ],
    });
    expect(reviewUnderlayOpeningImpacts(model, "prior", "revised", ["unaffected"], 100).affected).toEqual([]);
    expect(() => reviewUnderlayOpeningImpacts(model, "prior", "higher", ["selected"], 1)).toThrow("same saved level");
    expect(() => reviewUnderlayOpeningImpacts(model, "prior", "revised", ["w-south"], 1)).toThrow("not a saved native opening");
    expect(() => reviewUnderlayOpeningImpacts(model, "prior", "revised", ["selected", "selected"], 1)).toThrow("distinct");
    expect(JSON.stringify(model)).toBe(frozen);
  });

  it("persists an original file digest separately from extracted vectors and PDF measurement evidence", () => {
    const model = sampleBuilding();
    const dxf = exportDxf(model, { kind: "view", viewId: asElementId("v-plan") }, { unit: "mm" }, STAMP);
    const parsed = parseCadFile(dxf.bytes, { format: "dxf" });
    const sourceFileDigest = `sha256:${createHash("sha256").update(dxf.bytes).digest("hex")}`;
    const linked = runAll(model, [{
      type: "place_underlay",
      underlayId: "source-check",
      levelId: "L1",
      source: { format: "dxf", provider: "local.cad", ref: "source-check.dxf", name: "A-101.dxf", sourceFileDigest },
      calibration: { method: "cad_units", unit: "mm" },
      vectors: parsed.vectors,
    }]);
    const reopened = JSON.parse(JSON.stringify(linked)) as ModelState;
    const sourceCheck = reopened.elements["source-check"] as DrawingUnderlay;
    expect(sourceCheck).toMatchObject({
      source: { sourceFileDigest },
    });
    expect(underlayVectorsOf(reopened.elements, sourceCheck)).toMatchObject({ sourceVersion: parsed.sourceVersion });
    expect(reopened.elements["source-check"]).not.toHaveProperty("source.sourceDigest");
    const edited = runAll(reopened, [{ type: "edit_underlay", underlayId: "source-check", opacityPct: 51 }]);
    expect(edited.elements["source-check"]).toHaveProperty("source.sourceFileDigest", sourceFileDigest);
  });

  it.each(["2d", "3d"] as const)("preserves absolute survey coordinates in %s DXF and DWG", mode => {
    const x = 400_000_000, y = 4_540_000_000;
    const model = runAll(sampleBuilding(), [{
      type: "create_element", elementId: "survey", kind: "wall", levelId: "L1",
      placement: { kind: "line", start: { x, y }, end: { x: x + 2150, y } },
      size: { thicknessMm: 200, heightMm: 3100 },
    }]);
    for (const [format, write] of [["dxf", exportDxf], ["dwg", exportDwg]] as const) {
      const out = write(model, { kind: "elements", ids: [asElementId("survey")] }, { mode, unit: "mm", centerAtOrigin: false }, STAMP);
      expect(parseCadFile(out.bytes, { format }).vectors.bounds).toMatchObject({
        minX: x, maxX: x + 2150, minY: y - 100, maxY: y + 100,
      });
    }
  });

  it("exports deterministic binary DWG (AC1015/AC1018/AC1032) and DXF across model, level, elements, view, and sheet scopes", () => {
    const model = sampleBuilding();
    const project = { id: model.modelId, name: "CAD Test Building" };

    // Determinism via EXPORT_TARGET_POINT
    expect(exportTargetDeterminismProblem("dwg", { model, project, timeStamp: STAMP, scope: { kind: "model" } })).toBeNull();
    expect(exportTargetDeterminismProblem("dxf", { model, project, timeStamp: STAMP, scope: { kind: "model" } })).toBeNull();

    // Binary DWG magic headers across AutoCAD releases
    for (const version of ["AC1015", "AC1018", "AC1032"] as const) {
      const out = exportDwg(model, { kind: "model" }, { version, unit: "in" }, STAMP);
      const magic = Buffer.from(out.bytes.slice(0, 6)).toString("ascii");
      expect(magic).toBe(version);
      expect(out.counts?.faces ?? 0).toBeGreaterThan(0);
      expect(out.layerNames).toEqual(expect.arrayContaining(["A-WALL"]));
    }

    // View scope (true-scale 2D floor plan + section)
    const planDwg = exportTo("dwg", { model, project, timeStamp: STAMP, scope: { kind: "view", viewId: asElementId("v-plan") }, options: { unit: "ft" } });
    expect(Buffer.from(planDwg.bytes.slice(0, 6)).toString("ascii")).toBe("AC1018");
    expect(planDwg.row.counts.lines ?? 0).toBeGreaterThan(0);

    const secDwg = exportTo("dwg", { model, project, timeStamp: STAMP, scope: { kind: "view", viewId: asElementId("v-sec") }, options: { unit: "in" } });
    expect(secDwg.row.counts.lines ?? 0).toBeGreaterThan(0);

    // Sheet scope
    const sheetDxf = exportTo("dxf", { model, project, timeStamp: STAMP, scope: { kind: "sheet", sheetId: asElementId("sheet-a1") }, options: { unit: "in" } });
    expect(sheetDxf.row.counts.entities ?? 0).toBeGreaterThan(10);
    expect(Buffer.from(sheetDxf.bytes).toString("utf8")).toContain("ENTITIES");

    // Elements scope
    const elemDwg = exportDwg(model, { kind: "elements", ids: [asElementId("w-south")] }, { unit: "mm", mode: "2d" }, STAMP);
    expect(elemDwg.counts?.edges ?? 0).toBeGreaterThan(0);

    // DXF helper
    const modelDxf = exportDxf(model, { kind: "level", levelId: asElementId("L1") }, { unit: "ft" }, STAMP);
    expect(modelDxf.bytes.byteLength).toBeGreaterThan(500);
  });

  it("round-trips binary DWG into 3D level, reference plane, and section view_plane underlays and draws them in plan & section", () => {
    const model = sampleBuilding();
    const planDwg = exportDwg(model, { kind: "view", viewId: asElementId("v-plan") }, { unit: "ft" }, STAMP);
    const parsedPlan = parseCadFile(planDwg.bytes, { fileName: "A-101_Background.dwg" });
    expect(parsedPlan.format).toBe("dwg");
    expect(parsedPlan.cadUnit).toBe("ft");
    expect(parsedPlan.vectors.segments.length).toBeGreaterThan(0);

    const secDwg = exportDwg(model, { kind: "view", viewId: asElementId("v-sec") }, { unit: "in" }, STAMP);
    const parsedSec = parseCadFile(secDwg.bytes, { fileName: "A-201_Section.dwg" });
    expect(parsedSec.format).toBe("dwg");
    expect(parsedSec.cadUnit).toBe("in");
    expect(parsedSec.vectors.segments.length).toBeGreaterThan(0);

    const basePlanCount = buildViewScene(model, "v-plan").scene.primitives.length;
    const baseSecCount = buildViewScene(model, "v-sec").scene.primitives.length;

    const linked = runAll(model, [
      {
        type: "place_underlay",
        underlayId: "cad-plan-l1",
        levelId: "L1",
        source: { format: "dwg", provider: "local.cad", ref: "a101.dwg", name: "A-101_Background.dwg" },
        placement: { kind: "level", levelId: "L1" },
        calibration: { method: "cad_units", unit: "ft" },
        vectors: parsedPlan.vectors,
        displayMode: "background",
        colorMode: "halftone",
        opacityPct: 45,
      },
      {
        type: "place_underlay",
        underlayId: "cad-sec-aa",
        levelId: "L1",
        source: { format: "dwg", provider: "local.cad", ref: "a201.dwg", name: "A-201_Section.dwg" },
        placement: { kind: "view_plane", viewId: "v-sec" },
        calibration: { method: "cad_units", unit: "in" },
        vectors: parsedSec.vectors,
        displayMode: "background",
        colorMode: "preserve",
        opacityPct: 60,
      },
      {
        type: "place_underlay",
        underlayId: "cad-ref-plane",
        levelId: "L1",
        source: { format: "dwg", provider: "local.cad", ref: "ref.dwg", name: "Centerline_Elevation.dwg" },
        placement: { kind: "reference_plane", referencePlaneId: "rp-axis", baseElevationMm: 0 },
        calibration: { method: "cad_units", unit: "in" },
        vectors: parsedSec.vectors,
      },
    ]);

    // Verify 3D frames
    const uPlan = linked.elements["cad-plan-l1"];
    const uSec = linked.elements["cad-sec-aa"];
    const uRef = linked.elements["cad-ref-plane"];
    expect(uPlan?.kind).toBe("drawing_underlay");
    expect(uSec?.kind).toBe("drawing_underlay");
    expect(uRef?.kind).toBe("drawing_underlay");

    if (uPlan?.kind === "drawing_underlay" && uSec?.kind === "drawing_underlay" && uRef?.kind === "drawing_underlay") {
      const fPlan = resolveUnderlayFrame(linked.elements, uPlan);
      const fSec = resolveUnderlayFrame(linked.elements, uSec);
      const fRef = resolveUnderlayFrame(linked.elements, uRef);
      expect(fPlan?.orientation).toBe("horizontal");
      expect(fSec?.orientation).toBe("vertical");
      expect(fSec?.vAxis).toEqual({ x: 0, y: 0, z: 1 });
      expect(fRef?.orientation).toBe("vertical");
      expect(fRef?.hostLabel).toBe("Centerline Axis");

      const worldSec = underlayWorldGeometry(linked.elements, uSec);
      expect(worldSec?.segments.length).toBeGreaterThan(0);
      // Section underlay sits in vertical plane y = 8 ft
      expect(worldSec?.segments[0]?.a.y).toBeCloseTo(8 * FT, 1);
    }

    // Both plan view and section view draw the linked CAD geometry
    const afterPlanCount = buildViewScene(linked, "v-plan").scene.primitives.length;
    const afterSecCount = buildViewScene(linked, "v-sec").scene.primitives.length;
    expect(afterPlanCount).toBeGreaterThan(basePlanCount);
    expect(afterSecCount).toBeGreaterThan(baseSecCount);

    // Sheet builds cleanly with linked CAD underlays in both viewports
    const sheetScene = buildSheetSceneFor(linked, "sheet-a1", { projectName: "CAD Test" });
    expect(sheetScene.primitives.length).toBeGreaterThan(afterPlanCount);

    // AI alignment check: walls align cleanly with the exported floor plan DWG, while a shifted wall is flagged!
    const withShifted = runAll(linked, [
      {
        type: "create_element",
        elementId: "w-shifted",
        kind: "wall",
        levelId: "L1",
        placement: { kind: "line", start: { x: 4 * FT, y: 1.2 * FT }, end: { x: 16 * FT, y: 1.2 * FT } },
        size: { thicknessMm: 150, heightMm: 10 * FT },
      },
    ]);
    const report = checkUnderlayAlignment(withShifted, asElementId("cad-plan-l1"), {
      kinds: ["wall"],
      toleranceMm: 60,
      searchRadiusMm: 800,
    });
    expect(report.checkedCount).toBe(5);
    expect(report.alignedCount).toBe(4);
    expect(report.shiftedCount).toBe(1);
    const shiftedItem = report.items.find((i) => i.elementId === "w-shifted");
    expect(shiftedItem?.status).toBe("shifted");
    expect(shiftedItem?.offsetMm).toBeCloseTo(190.8, 0);
    expect(shiftedItem?.deltaMm).not.toBeNull();
  });

  it("extracts vector linework and text from a scaled PDF operator stream", () => {
    // PDF ops matching pdfjs OPS constants: moveTo(13), lineTo(14), rectangle(19), stroke(20), constructPath(91)
    const OPS = { save: 10, restore: 11, transform: 12, moveTo: 13, lineTo: 14, curveTo: 15, curveTo2: 16, curveTo3: 17, closePath: 18, rectangle: 19, stroke: 20, closeStroke: 21, fill: 22, eoFill: 23, fillStroke: 24, eoFillStroke: 25, closeFillStroke: 26, closeEOFillStroke: 27, endPath: 28, setStrokeRGBColor: 59, setStrokeGray: 57, setStrokeCMYKColor: 61, setFillRGBColor: 58, setFillGray: 56, setFillCMYKColor: 60, constructPath: 91 };
    const opList = {
      fnArray: [
        OPS.setStrokeRGBColor,
        OPS.moveTo,
        OPS.lineTo,
        OPS.stroke,
        OPS.rectangle,
        OPS.stroke,
      ],
      argsArray: [
        [0.1, 0.2, 0.6],
        [72, 72],
        [288, 72],
        [],
        [72, 144, 144, 72],
        [],
      ],
    };
    const { vectors } = extractPdfVectorsFromOps(
      opList,
      OPS,
      [{ str: "OFFICE 101", transform: [12, 0, 0, 12, 100, 170] }],
      612,
      792,
    );
    expect(vectors.segments.length).toBeGreaterThanOrEqual(5);
    expect(vectors.texts?.some((t) => t.text.includes("OFFICE 101"))).toBe(true);

    // Same linework with no text items: keep the linework and warn about the missing text.
    const noText = extractPdfVectorsFromOps(opList, OPS, [], 612, 792);
    expect(noText.vectors.segments.length).toBeGreaterThanOrEqual(5);
    expect(noText.vectors.texts).toBeUndefined();
    expect(noText.warnings).toEqual(["Vector linework was extracted from this PDF page, but no usable text was found on it; room labels and other text were not imported."]);

    // One valid text item clears the warning.
    const oneText = extractPdfVectorsFromOps(opList, OPS, [{ str: "OFFICE 101", transform: [12, 0, 0, 12, 100, 170] }], 612, 792);
    expect(oneText.warnings).toEqual([]);
  });

  it("reads pdf.js flat path buffers and skips a path without one", () => {
    const OPS = { save: 10, restore: 11, transform: 12, moveTo: 13, lineTo: 14, curveTo: 15, curveTo2: 16, curveTo3: 17, closePath: 18, rectangle: 19, constructPath: 91 };
    const path = [0, 72, 72, 1, 288, 72, 1, 288, 144, 4];
    const read = (buffer: unknown) => extractPdfVectorsFromOps({ fnArray: [OPS.constructPath], argsArray: [[20, [buffer], null]] }, OPS, [], 612, 792).vectors.segments;
    const expected = [[72, 72, 288, 72, 0], [288, 72, 288, 144, 0], [288, 144, 72, 72, 0]];
    expect(read(new Float32Array(path))).toEqual(expected);
    expect(read(path)).toEqual(expected);
    for (const missing of [null, undefined, 7, {}]) expect(read(missing)).toEqual([]);
  });

  it("keeps a pinned PDF on empty or text-only scan reload, but accepts linework without labels", () => {
    const expectedDigest = "sha256:" + "c".repeat(64);
    const source = { provider: "model.files", ref: "original", format: "pdf" as const, page: 2, name: "Plan.pdf", sourceFileDigest: expectedDigest };
    const vectors = { layers: [{ name: "Plan" }], segments: [[0, 0, 100, 0, 0] as const], bounds: { minX: 0, minY: 0, maxX: 100, maxY: 100 } };
    const place = {
      type: "place_underlay" as const, underlayId: "paper", levelId: "L1", source, locked: true,
      calibration: { method: "stated_scale" as const, scale: "1:100" }, vectors,
    };
    const before = runAll(sampleBuilding(), [place]);
    const replacement = { ...source, expectedDigest, ref: "revision", sourceFileDigest: "sha256:" + "d".repeat(64) };
    const reload = { type: "edit_underlay" as const, underlayId: "paper", replacement };
    const labels = { ...vectors, segments: [], texts: [{ text: "LEVEL 1", height: 12, x: 1, y: 1, layerIndex: 0 }] };
    for (const scan of [{ ...vectors, segments: [] }, labels]) {
      expect(() => runAll(before, [{ ...reload, vectors: scan }])).toThrow(/linework/);
      expect(before.elements.paper).toMatchObject({ source, locked: true });
      expect(underlayVectorsOf(before.elements, before.elements.paper as DrawingUnderlay)).toEqual(vectors);
    }
    expect(runAll(before, [{ ...reload, vectors }]).elements.paper).toHaveProperty("source.ref", "revision");
    const annotations = runAll(sampleBuilding(), [{ ...place, vectors: labels }]);
    expect(runAll(annotations, [{ ...reload, vectors: labels }]).elements.paper).toHaveProperty("source.ref", "revision");
  });

  it("seeds Showcase with linked CAD plan + vertical section, builds 3D batches, verifies alignment, and exports DWG", () => {
    const showcase = createShowcaseDemoModel();
    const batches3d = buildVectorUnderlayBatches(showcase.elements, { mode: "3d" });
    expect(batches3d.length).toBeGreaterThanOrEqual(2);
    const planBatch = batches3d.find((b) => b.underlayId === "cad-arch-plan-l1");
    const secBatch = batches3d.find((b) => b.underlayId === "cad-arch-sec-ew");
    expect(planBatch).toBeDefined();
    expect(planBatch!.segmentCount).toBeGreaterThan(20);
    expect(secBatch).toBeDefined();
    expect(secBatch!.segmentCount).toBeGreaterThan(10);

    // M-403 is a separate apartment at (460 m, 220 m). Verify its seven
    // walls really are beyond the plan before expecting them to miss it.
    const apartment = [
      "m403-wall-facade", "m403-wall-east", "m403-wall-north", "m403-wall-west",
      "m403-wall-bedroom", "m403-wall-bath", "m403-wall-laundry",
    ];
    const plan = showcase.elements["cad-arch-plan-l1"];
    if (plan?.kind !== "drawing_underlay") throw new Error("Missing Showcase plan link");
    const world = underlayWorldGeometry(showcase.elements, plan);
    if (!world?.bounds3d) throw new Error("Missing Showcase plan geometry");
    expect(planBatch!.segmentCount).toBe(world.segments.length);
    const searchRadiusMm = 500;
    for (const id of apartment) {
      const wall = showcase.elements[id];
      if (wall?.kind !== "wall") throw new Error(`Missing M-403 wall ${id}`);
      expect(Math.min(wall.start.x, wall.end.x)).toBeGreaterThan(world.bounds3d.max.x + searchRadiusMm);
    }

    // Check every wall, including those outside the campus DWG.
    // The 24 in north curb is the only upper deck wall whose probe is within 4 m of the plan.
    const offCampus = [
      ...apartment,
      "showcase-sill-wall",
      "pc-existing-wall", // EW-1 in the separate S-601 bay, about 400 m north and east of the campus.
      "pc-bp-cmu-1", "pc-bp-bw-3", "pc-bp-bw-4", // S-601's beam pocket walls, just south of that bay.
      "m211-ext-wall", "m211-head-wall", // M-211 wall studies are 460 m east, 30 ft apart outside the campus DWG.
      "a1080-wall-p1-w", "a1080-wall-p1-e", "a1080-wall-p1-s", "a1080-wall-p1-n", "a1080-wall-p2-n", "p109-entry-wall", "p109-interior-wall",
      "a501-wall-s", "a501-wall-e", "a501-wall-n", "a501-wall-w", // The A-501 material sample pavilion, south of the A-1080 garage.
      // The A-1097 printed 3D pavilion sits outside the campus DWG at (470 m, 560 m): its Level 1 walls and partitions.
      "a1097-wall-l1-0", "a1097-wall-l1-1", "a1097-wall-l1-2", "a1097-wall-l1-3", "a1097-partition-under-floor", "a1097-partition-under-hole",
      // A-1077's partitions under their own slab at (300 m, 300 m), away from the campus.
      "showcase-heads-as-drawn", "showcase-heads-to-level", "showcase-heads-to-slab",
      // A-1101's window-trim facade sits outside the campus DWG at (560 m, 560 m).
      "a1101-facade",
    ];
    // S-603 sits east of the entire DWG. Both bearing walls must be outside the alignment probe.
    // So does A-202's strip of partitions and the two walls its tee bears on.
    // A-109’s standalone garage wall hosts OH-1 outside the A-101 campus plan.
    // M-204’s rated barrier and low wall are both on the remote riser study.
    // A-207's isolated wall hosts its barrier and two flashed openings.
    // A-1162 shows sill heights on a low wall outside the campus survey.
    const eastWalls = ["showcase-low-wall", "a207-wall", "m204-barrier", "m204-low-wall", "showcase-ohdoor-wall", "s603-bw-1", "s603-bw-2", "a202-p1", "a202-p2", "a202-p3", "a202-p4", "a202-p5", "a202-p6", "a202-bw1", "a202-bw2"];
    const campus = showcase.elements["cad-arch-plan-l1"];
    if (campus?.kind !== "drawing_underlay") throw new Error("Missing campus plan link");
    const extents = underlayWorldGeometry(showcase.elements, campus)?.bounds3d;
    if (!extents) throw new Error("Missing campus plan extents");
    // Storefront studies share one group. Verify each wall by identity and
    // check it against the real DWG bounds just like the other east walls.
    const storefrontWalls = [
      "showcase-storefront-wall", "showcase-mullions-wall",
      "showcase-glass-wall", "showcase-glass-backdrop",
      "a1114-south", "a1114-east", "a1114-north", "a1114-west", "a1114-storefront",
    ];
    expect(Object.values(showcase.elements)
      .filter((el) => el.kind === "wall" && el.groupId === "group-a1111-storefront")
      .map((wall) => wall.id).sort()).toEqual([...storefrontWalls].sort());
    // A-1183's two open showers have their own pairs of walls east of the survey.
    const showerWalls = ["a1183-1-north", "a1183-1-west", "a1183-2-north", "a1183-2-west"];
    expect(Object.values(showcase.elements)
      .filter((el) => el.kind === "wall" && el.groupId === "group-a1183")
      .map((wall) => wall.id).sort()).toEqual(showerWalls);
    for (const id of [...eastWalls, ...storefrontWalls, ...showerWalls]) {
      const wall = showcase.elements[id];
      if (wall?.kind !== "wall") throw new Error(`Missing off-campus wall ${id}`);
      expect(Math.min(wall.start.x, wall.end.x) - wall.thickness / 2).toBeGreaterThan(extents.max.x + searchRadiusMm);
    }
    offCampus.push(...eastWalls, ...storefrontWalls, ...showerWalls);
    // These isolated studies sit east of the campus DWG, including the G-058 device host. Check each wall’s actual location before counting it.
    for (const [groupId, count] of [["group-g058-trial", 1], ["group-g441-playable-parts", 2], ["group-a1096-basin", 8], ["group-a1095-water", 4], ["group-a1098-door-holes", 1], ["group-a1103-renovation", 10], ["group-a203-shell", 5], ["group-a204-studs", 4], ["group-a205-indoor-decks", 14], ["group-a1104-furniture-plans", 4], ["group-a1105-headers", 5], ["group-a1108-wall-type-thickness", 6], ["group-a1110-mediterranean", 4], ["group-a1102-landscape", 4], ["group-g917-ifc-layers", 3], ["group-m307-thermal-shell", 6], ["group-m409-dryer-exhaust", 1], ["group-s604-frame-parts", 2], ["group-s531-stem-walls", 6], ["group-s606-wood-trusses", 2], ["group-a206-ceiling-crossings", 1], ["group-a208-recesses", 3], ["group-a1190-opening-marks", 1]] as const) {
      const exampleWalls = Object.values(showcase.elements).filter((el) => el.kind === "wall" && el.groupId === groupId);
      expect(exampleWalls).toHaveLength(count);
      for (const wall of exampleWalls) {
        if (wall.kind !== "wall") throw new Error(`Missing wall in ${groupId}`);
        expect(Math.min(wall.start.x, wall.end.x) - wall.thickness / 2).toBeGreaterThan(extents.max.x + searchRadiusMm);
        offCampus.push(wall.id);
      }
    }
    // These isolated level-one wall studies also sit east of the campus DWG.
    for (const [groupId, count] of [
      ["group-a1195", 3],
      ["group-s607-wall-framing", 4],
      ["group-s608-wood-design", 1],
      ["group-s609-floor-framing", 3],
      ["group-s610-roof-framing", 2],
      ["group-s611-gravity-transfer", 4],
      ["group-s612-lateral", 4],
      ["group-s613-residential-design", 5],
      ["group-s615-house", 5],
      ["group-s622-portal-frames", 4],
      ["group-s623-concealed-spaces", 5],
      ["group-s624-load-path", 2],
      ["group-s627-service-coordination", 6],
      ["group-s649-service-networks", 7],
      ["group-s625-house-setup", 12],
      ["group-s628-floor-openings", 5],
      ["group-s631-steel-framing", 4],
      ["group-s632-masonry", 9],
      ["group-s617-foundation", 32],
      ["group-s635-steel-decks", 23],
      ["group-s643-wood-engineering", 6],
      ["group-s646-roof-shapes", 12],
      ["group-s647-shaped-floors", 4],
      ["group-s648-raked-wall", 5],
      ["group-s651-sloped-members", 8],
      ["group-s661-steel-building", 2],
    ] as const) {
      // The Level 1 plan is checked against Level 1 walls: a two-story study's upper walls aren't compared with it.
      const studyWalls = Object.values(showcase.elements).filter((el) => el.kind === "wall" && el.groupId === groupId && levelOf(showcase.elements, el)?.id === "L1");
      expect(studyWalls).toHaveLength(count);
      for (const wall of studyWalls) {
        if (wall.kind !== "wall") throw new Error(`Missing wall in ${groupId}`);
        expect(Math.min(wall.start.x, wall.end.x) - wall.thickness / 2).toBeGreaterThan(extents.max.x + searchRadiusMm);
        offCampus.push(wall.id);
      }
    }
    // A-1170's two walls share a footprint northeast of the campus.
    // Only the Level 1 source wall is in range of the plan vertically.
    const copySource = showcase.elements["a1170-w-1c-north"];
    if (copySource?.kind !== "wall" || copySource.groupId !== "group-a1170-wall-copy") throw new Error("Missing A-1170 source wall");
    expect(levelOf(showcase.elements, copySource)?.id).toBe("L1");
    expect(Math.min(copySource.start.x, copySource.end.x) - copySource.thickness / 2).toBeGreaterThan(extents.max.x + searchRadiusMm);
    expect(Math.min(copySource.start.y, copySource.end.y) - copySource.thickness / 2).toBeGreaterThan(extents.max.y + searchRadiusMm);
    offCampus.push(copySource.id);
    // A-1171's walls stand next to A-1170's, in the same group; again only the Level 1 walls are in range.
    const joinedCopy = Object.values(showcase.elements).filter((el) => el.kind === "wall" && el.id.startsWith("a1171-") && levelOf(showcase.elements, el)?.id === "L1");
    expect(joinedCopy.map((el) => el.id).sort()).toEqual(["a1171-w-1j-east", "a1171-w-1j-north", "a1171-w-1j-south", "a1171-w-1j-tee"]);
    for (const wall of joinedCopy) {
      if (wall.kind !== "wall" || wall.groupId !== "group-a1170-wall-copy") throw new Error(`A-1171 wall ${wall.id} isn't in the wall copy group`);
      expect(Math.min(wall.start.x, wall.end.x) - wall.thickness / 2).toBeGreaterThan(extents.max.x + searchRadiusMm);
      offCampus.push(wall.id);
    }
    // A-1173's wall stands north of A-1171's, in the same group; only its Level 1 wall is in range.
    const mountedCopy = showcase.elements["a1173-w-1k-north"];
    if (mountedCopy?.kind !== "wall" || mountedCopy.groupId !== "group-a1170-wall-copy") throw new Error("Missing A-1173 source wall");
    expect(levelOf(showcase.elements, mountedCopy)?.id).toBe("L1");
    expect(Math.min(mountedCopy.start.x, mountedCopy.end.x) - mountedCopy.thickness / 2).toBeGreaterThan(extents.max.x + searchRadiusMm);
    offCampus.push(mountedCopy.id);
    // A-1175's shortened wall is also a separate Level 1 study beyond the survey.
    const reviewWall = showcase.elements["a1175-wall"];
    if (reviewWall?.kind !== "wall" || reviewWall.groupId !== "group-a1170-wall-copy") throw new Error("Missing A-1175 review wall");
    expect(levelOf(showcase.elements, reviewWall)?.id).toBe("L1");
    expect(Math.min(reviewWall.start.x, reviewWall.end.x) - reviewWall.thickness / 2).toBeGreaterThan(extents.max.x + searchRadiusMm);
    offCampus.push(reviewWall.id);
    // G-035 and G-038 have separate door sample walls north of the campus plan.
    // G-443's walk game and G-448's chase are each played in a shell north of the plan, and G-447's powered room and G-460’s door frame and G-461’s three walk study walls stand further north.
    // A-1260's walls read from a vector PDF stand at (-240 m, 600 m), north and west of the plan.
    for (const [groupId, count] of [["group-g038-schedule-review", 1], ["group-g443-walk-game", 1], ["group-g447-powered-room", 4], ["group-g448-chase-game", 2], ["group-g455-door-hardware", 1], ["group-a1260-plan-read", 11], ["group-g460-hollow-metal", 1], ["group-g461-inside", 3], ["group-g035-tag-audit", 1]] as const) {
      const northWalls = Object.values(showcase.elements).filter((el) => el.kind === "wall" && el.groupId === groupId);
      expect(northWalls).toHaveLength(count);
      for (const wall of northWalls) {
        if (wall.kind !== "wall") throw new Error(`Missing wall in ${groupId}`);
        expect(Math.min(wall.start.y, wall.end.y) - wall.thickness / 2).toBeGreaterThan(extents.max.y + searchRadiusMm);
        offCampus.push(wall.id);
      }
    }
    // A-1120 sits west of the DWG. Only the two office partitions have a midpoint
    // within 4 m of the Level 1 plane. The 34 ft warehouse walls are above the probe.
    const warehouseWalls = Object.values(showcase.elements).filter((el) => el.kind === "wall" && el.groupId === "group-a1120-starter");
    expect(warehouseWalls).toHaveLength(12);
    const officeIds = ["a1120-office-wall-east-1", "a1120-office-wall-south-1"];
    for (const wall of warehouseWalls) {
      if (wall.kind !== "wall") throw new Error("Missing A-1120 wall");
      expect(levelOf(showcase.elements, wall)?.id).toBe("L1");
      expect(Math.max(wall.start.x, wall.end.x) + wall.thickness / 2).toBeLessThan(extents.min.x - searchRadiusMm);
      expect(wall.height / 2 <= 4000).toBe(officeIds.includes(wall.id));
    }
    offCampus.push(...officeIds);
    // G-057's asset-basis envelope walls stand west and north of the plan (-210 m, +340 m).
    const g057Walls = Object.values(showcase.elements).filter((el) => el.kind === "wall" && el.groupId === "group-g057-hall");
    expect(g057Walls).toHaveLength(3);
    for (const wall of g057Walls) {
      if (wall.kind !== "wall") throw new Error("Missing G-057 envelope wall");
      expect(Math.max(wall.start.x, wall.end.x) + wall.thickness / 2).toBeLessThan(extents.min.x - searchRadiusMm);
      offCampus.push(wall.id);
    }
    // G-912's imported IFC partition is west of the plan. Verify the full
    // wall clears the search area before expecting this exact ID to miss.
    const partition = showcase.elements["imp.showcase-ifc.2kEpT0dQX3x8vUa1Lr5wQe"];
    if (partition?.kind !== "wall") throw new Error("Missing G-912 imported partition");
    expect(Math.max(partition.start.x, partition.end.x) + partition.thickness / 2)
      .toBeLessThan(extents.min.x - searchRadiusMm);
    offCampus.push(partition.id);
    // So is G-914's imported wall with its openings, 12 m north of it.
    const holed = showcase.elements["imp.showcase-ifc-holes.3hOlEsWaLl0dQX3x8vUa1L"];
    if (holed?.kind !== "wall") throw new Error("Missing G-914 imported wall");
    expect(Math.max(holed.start.x, holed.end.x) + holed.thickness / 2).toBeLessThan(extents.min.x - searchRadiusMm);
    offCampus.push(holed.id);
    // And G-914's two-leaf wall, 3 m south of that one: its inner leaf and the outer leaf's two pieces.
    for (const id of ["imp.showcase-ifc-holes.3hOlEsInNr0dQX3x8vUa1L", "imp.showcase-ifc-holes.3hOlEsOuTa0dQX3x8vUa1L", "imp.showcase-ifc-holes.3hOlEsOuTb0dQX3x8vUa1L"]) {
      const leaf = showcase.elements[id];
      if (leaf?.kind !== "wall") throw new Error(`Missing G-914 imported leaf ${id}`);
      expect(Math.max(leaf.start.x, leaf.end.x) + leaf.thickness / 2).toBeLessThan(extents.min.x - searchRadiusMm);
      offCampus.push(leaf.id);
    }
    // G-952 imports two coded partitions west of the DWG. Both must stay unmatched.
    for (const id of ["imp.showcase-ifc-codes.0cOdEsWaLlOnE0dQX3x8v1", "imp.showcase-ifc-codes.0cOdEsWaLlTwO0dQX3x8v2"]) {
      const wall = showcase.elements[id];
      if (wall?.kind !== "wall") throw new Error(`Missing G-952 imported wall ${id}`);
      expect(Math.max(wall.start.x, wall.end.x) + wall.thickness / 2).toBeLessThan(extents.min.x - searchRadiusMm);
      offCampus.push(wall.id);
    }
    // The two G-934 imported walls are west of the survey, including both faces.
    for (const id of ["imp.showcase-ifc-checks.0cHeCkWaLlOnE0dQX3x8v1", "imp.showcase-ifc-checks.0cHeCkWaLlTwIcE0dQX3x2"]) {
      const wall = showcase.elements[id];
      if (wall?.kind !== "wall" || wall.groupId !== "group-g934-ifc-import-checks") throw new Error(`Missing G-934 wall ${id}`);
      expect(Math.max(wall.start.x, wall.end.x) + wall.thickness / 2).toBeLessThan(extents.min.x - searchRadiusMm);
      offCampus.push(wall.id);
    }
    // G-451's door stands in its own two walls, drawn twice, far north of the building.
    for (const id of ["hinge", "strike", "hinge-stopped", "strike-stopped"].map((name) => `showcase-moves-wall-${name}`)) {
      const wall = showcase.elements[id];
      if (wall?.kind !== "wall") throw new Error(`Missing G-451 wall ${id}`);
      expect(Math.min(wall.start.y, wall.end.y) - wall.thickness / 2).toBeGreaterThan(extents.max.y + searchRadiusMm);
      offCampus.push(wall.id);
    }
    // G-459's roof stands on four walls of its own, farther north still.
    for (const id of ["south", "east", "north", "west"].map((side) => `showcase-service-wall-${side}`)) {
      const wall = showcase.elements[id];
      if (wall?.kind !== "wall") throw new Error(`Missing G-459 wall ${id}`);
      expect(Math.min(wall.start.y, wall.end.y) - wall.thickness / 2).toBeGreaterThan(extents.max.y + searchRadiusMm);
      offCampus.push(wall.id);
    }
    // G-963's site office and its new partition are east of the campus survey.
    for (const id of ["s", "e", "n", "w", "partition"].map((side) => `g963-wall-${side}`)) {
      const wall = showcase.elements[id];
      if (wall?.kind !== "wall" || wall.groupId !== "group-g963-site-office") throw new Error(`Missing G-963 wall ${id}`);
      expect(Math.min(wall.start.x, wall.end.x) - wall.thickness / 2).toBeGreaterThan(extents.max.x + searchRadiusMm);
      offCampus.push(wall.id);
    }
    // S-602's girt runs along a wall of its own, on that sheet's strip far east of the building.
    const girtWall = showcase.elements["st-wall-1"];
    if (girtWall?.kind !== "wall") throw new Error("Missing S-602 wall W-1");
    expect(Math.min(girtWall.start.x, girtWall.end.x) - girtWall.thickness / 2).toBeGreaterThan(extents.max.x + searchRadiusMm);
    offCampus.push(girtWall.id);
    // P-157 shows a detached room in two views. All four walls lie beyond the survey.
    for (const id of ["p157-wall-1", "p157-wall-2", "p157-wall-3", "p157-wall-4"]) {
      const wall = showcase.elements[id];
      if (wall?.kind !== "wall" || wall.groupId !== "group-p157-hide-categories") throw new Error(`Missing P-157 wall ${id}`);
      expect(Math.min(wall.start.x, wall.end.x) - wall.thickness / 2).toBeGreaterThan(extents.max.x + searchRadiusMm);
      offCampus.push(wall.id);
    }
    // Both roof overflow studies stand on separate parapets east of the survey.
    for (const [id, group] of [["p147-parapet-1", "group-p147"], ["p167-parapet-1", "group-p167-nozzles"]] as const) {
      const parapet = showcase.elements[id];
      if (parapet?.kind !== "wall" || parapet.groupId !== group) throw new Error(`Missing ${id} parapet`);
      expect(Math.min(parapet.start.x, parapet.end.x) - parapet.thickness / 2).toBeGreaterThan(extents.max.x + searchRadiusMm);
      offCampus.push(parapet.id);
    }
    // The wall in the M-155 busway comparison also lies east of the survey.
    const obstacle = showcase.elements["m155-wall"];
    if (obstacle?.kind !== "wall" || obstacle.groupId !== "group-m155-route-compare") throw new Error("Missing M-155 obstacle");
    expect(Math.min(obstacle.start.x, obstacle.end.x) - obstacle.thickness / 2).toBeGreaterThan(extents.max.x + searchRadiusMm);
    offCampus.push(obstacle.id);
    const wallIds = Object.values(showcase.elements)
      .filter((el) => el.kind === "wall" && !("deleted" in el && el.deleted))
      .map((el) => asElementId(el.id));
    const align = checkUnderlayAlignment(showcase, asElementId("cad-arch-plan-l1"), {
      elementIds: wallIds,
      toleranceMm: 30,
      searchRadiusMm,
    });
    // A-103's seam study is inside the DWG extents, but only the two outer
    // type samples belong to the CAD plan. The middle run must remain absent.
    const seamWalls = ["split-wall-a", "split-wall-b"];
    for (const id of seamWalls) {
      const sample = showcase.elements[id];
      if (sample?.kind !== "wall" || sample.groupId !== "group-a103-seam") throw new Error(`Missing A-103 seam sample ${id}`);
      for (const outerId of ["type-swap-partition", "type-swap-cmu"]) {
        const outer = showcase.elements[outerId];
        if (outer?.kind !== "wall") throw new Error(`Missing type sample ${outerId}`);
        const faceGap = Math.abs(outer.start.y - sample.start.y) - (outer.thickness + sample.thickness) / 2;
        expect(faceGap).toBeGreaterThan(searchRadiusMm);
        expect(align.items.find(item => item.elementId === outerId)?.status).toBe("aligned");
      }
    }
    // A-1140 is another isolated sample wall to the north of the A-103
    // comparison. It must not gain an invented match in the base DWG.
    const rated = showcase.elements["rating-swap-wall"];
    if (rated?.kind !== "wall" || rated.groupId !== "group-a1140-rating-swap") throw new Error("Missing A-1140 rating sample");
    expect(align.items.find(item => item.elementId === rated.id)?.status).toBe("unmatched");
    // A-1177 is a separate synthetic office. Its four walls have no counterpart in the base file.
    const office = ["s", "e", "n", "w"].map(side => `a1177-wall-${side}`);
    for (const id of office) expect(showcase.elements[id]).toMatchObject({ kind: "wall", groupId: "group-a1177" });
    const expectedUnmatched = [...offCampus, ...seamWalls, rated.id, ...office];
    expect(align.alignedCount).toBeGreaterThan(5);
    expect(align.alignedCount).toBe(align.checkedCount - expectedUnmatched.length);
    expect(align.shiftedCount).toBe(0);
    expect(align.items.filter((i) => i.status === "unmatched").map((i) => i.elementId).sort()).toEqual(expectedUnmatched.sort());

    // Export Showcase Building Section — East-West to binary DWG (AC1018)
    const secDwg = exportDwg(
      showcase,
      { kind: "view", viewId: asElementId("view-sec-ew") },
      { unit: "in", version: "AC1018" },
      "2026-12-05T12:00:00Z",
    );
    expect(Buffer.from(secDwg.bytes.subarray(0, 6)).toString("ascii")).toBe("AC1018");
    expect(secDwg.counts?.entities).toBeGreaterThan(50);
  });
});
