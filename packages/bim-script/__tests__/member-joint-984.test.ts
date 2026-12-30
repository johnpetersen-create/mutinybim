/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { exportIfc } from "@permitzip/bim-ifc";
import {
  COLUMNS_HEAD_CUT_FEATURE,
  executeCommand,
  measureElement,
  withUpgradePolicy,
  type Column,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import { elementSolid } from "../../bim-kernel/src/drawing/solids";
import { serverProtocol } from "@permitzip/bim-sync";
import { elementSolids } from "@permitzip/bim-viewer-3d";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { building, checks, defineScript, evaluateClashes, runScript, sliceModel, units } from "../src";

installFirstPartyAddOns();

const { mm } = units;
const allPeers = <T>(fn: () => T): T => withUpgradePolicy(() => true, fn);
const junctionConfig = { types: ["junctions"], toleranceIn: 2 / 25.4 } as const;

const SERVER_FEATURES = serverProtocol().features;

async function applyScript(model: ModelState, script: ReturnType<typeof defineScript>): Promise<{ model: ModelState; reports: Record<string, unknown> }> {
  const slice = sliceModel(model, { all: true }, [], SERVER_FEATURES);
  const out = await allPeers(() => runScript(script, { slice, values: {}, scriptHash: "test-member-joint-984" }));
  let next = model;
  if (out.kind === "edits") {
    for (const batch of out.batches) {
      for (const cmd of batch.commands) {
        const applied = allPeers(() => executeCommand(next, cmd));
        if (!applied.ok) throw new Error(`Command ${cmd.type} refused: ${applied.error.message}`);
        next = applied.model;
      }
    }
  }
  const reports = Object.fromEntries((out.report ?? []).map((r) => [r.label, r.value]));
  return { model: next, reports };
}

function emptyMetricModel(): ModelState {
  const m = twoLevels();
  m.ok({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });
  return m.head;
}

describe("Issue #984: Define, verify, and model timber joints between posts, beams, and rafters", () => {
  it("runs the full Define -> Verify -> Preview -> Apply -> Re-verify workflow for the 80x120 mm post under 0.79-rise rafter across Coordination, 3D viewer, QTO, and IFC export", async () => {
    const setup = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const point = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
        const postId = building.column(ctx, {
          id: "post-1",
          level: "L1",
          at: point(0, 0),
          width: mm(80),
          depth: mm(120),
          height: mm(1000),
          columnMaterial: "timber",
        });
        const rafterId = building.roof(ctx, {
          id: "rafter-1",
          level: "L1",
          points: [point(-40, -100), point(40, -100), point(40, 100), point(-40, 100)],
          form: "shed",
          baseOffset: mm(921),
          thickness: mm(160),
          slopeDirectionDeg: 90,
          slopeRise: 0.79,
        });
        // Proximity alone must not infer any joint findings.
        ctx.report("beforeDefineClashes", checks.clashReport(ctx, { types: ["junctions"], tolerance: mm(2) }));
        const jointId = building.memberJoint(ctx, {
          id: "joint-1",
          lowerId: postId,
          upperId: rafterId,
          kind: "flush_bearing",
          lowerFace: "head",
          upperFace: "underside",
          tolerance: mm(2),
        });
        ctx.report("beforeVerify", building.verifyMemberJoint(ctx, jointId, { tolerance: mm(2) }));
        ctx.report("beforePreview", building.previewMemberJoint(ctx, { jointId, mode: "bevel" }));
      },
    });

    const step1 = await applyScript(emptyMetricModel(), setup);
    const beforeDefine = step1.reports.beforeDefineClashes as { total: number };
    expect(beforeDefine.total).toBe(0);

    // Before beveling: 47.4 mm overlap on one edge and 47.4 mm gap on the other.
    const beforeVerify = step1.reports.beforeVerify as {
      ok: boolean;
      coverage: string;
      maxGapMm: number;
      maxOverlapMm: number;
      findings: { issue: string; elementIds: string[] }[];
    };
    expect(beforeVerify.ok).toBe(false);
    expect(beforeVerify.coverage).toBe("full");
    expect(beforeVerify.maxGapMm).toBeCloseTo(47.4, 2);
    expect(beforeVerify.maxOverlapMm).toBeCloseTo(47.4, 2);
    expect(beforeVerify.findings).toHaveLength(2);
    for (const f of beforeVerify.findings) {
      expect(f.elementIds).toEqual(["joint-1", "post-1", "rafter-1"]);
    }

    // Preview is read-only: model still has no headCut, and preview predicts 0.0 mm after.
    expect((step1.model.elements["post-1"] as Column).headCut).toBeUndefined();
    const preview = step1.reports.beforePreview as {
      ok: boolean;
      headCut: { kind: string; riseX: number; riseY: number };
      before: { maxGapMm: number; maxOverlapMm: number };
      after: { maxGapMm: number; maxOverlapMm: number; coverage: string };
      cornerHeightsMm: { x: number; y: number; z: number }[];
      note: string;
    };
    expect(preview.ok).toBe(true);
    expect(preview.headCut).toEqual({ kind: "bevel", riseX: 0, riseY: 0.79 });
    expect(preview.before.maxGapMm).toBeCloseTo(47.4, 2);
    expect(preview.before.maxOverlapMm).toBeCloseTo(47.4, 2);
    expect(preview.after.coverage).toBe("full");
    expect(preview.after.maxGapMm).toBeCloseTo(0, 3);
    expect(preview.after.maxOverlapMm).toBeCloseTo(0, 3);
    expect(preview.note).toMatch(/does not infer fasteners/i);
    const previewZs = preview.cornerHeightsMm.map((c) => c.z).sort((a, b) => a - b);
    expect(previewZs[0]).toBeCloseTo(952.6, 2);
    expect(previewZs[3]).toBeCloseTo(1047.4, 2);

    // Coordination before bevel reports both 47.4 mm findings.
    expect(evaluateClashes(step1.model, junctionConfig)).toHaveLength(2);

    // Apply the approved bevel cut.
    const applyBevel = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        building.applyMemberJoint(ctx, { jointId: "joint-1", mode: "bevel" });
        ctx.report("afterVerify", building.verifyMemberJoint(ctx, "joint-1", { tolerance: mm(2) }));
      },
    });
    const step2 = await applyScript(step1.model, applyBevel);
    const afterVerify = step2.reports.afterVerify as { ok: boolean; maxGapMm: number; maxOverlapMm: number; findings: unknown[] };
    expect(afterVerify.ok).toBe(true);
    expect(afterVerify.maxGapMm).toBeCloseTo(0, 3);
    expect(afterVerify.maxOverlapMm).toBeCloseTo(0, 3);
    expect(afterVerify.findings).toEqual([]);

    // 1. Coordination: zero junction findings AND zero hard clash findings!
    expect(evaluateClashes(step2.model, junctionConfig)).toEqual([]);
    expect(evaluateClashes(step2.model, { types: ["hard"] })).toEqual([]);

    // 2. Kernel solid (sections & 3D vector views): sloped top ring 952.6 mm -> 1047.4 mm.
    const post = step2.model.elements["post-1"] as Column;
    const solid = elementSolid(step2.model, post, 0, "check")!;
    expect(solid.pieces).toHaveLength(1);
    const r1Zs = solid.pieces[0]!.r1.map((p) => p.z).sort((a, b) => a - b);
    expect(r1Zs[0]).toBeCloseTo(952.6, 2);
    expect(r1Zs[3]).toBeCloseTo(1047.4, 2);

    // 3. Interactive 3D viewer (`native-geometry.ts`): renders a sloped mesh solid (not a flat box!).
    const viewerSolids = elementSolids(post, undefined, step2.model);
    expect(viewerSolids).toHaveLength(1);
    const meshSolid = viewerSolids[0]!;
    expect(meshSolid.shape).toBe("mesh");
    if (meshSolid.shape === "mesh" && meshSolid.mesh) {
      // Scene Y is world Z in metres; center.y + local vertex y gives world Z in metres.
      let maxWorldZ = -Infinity;
      for (let i = 1; i < meshSolid.mesh.positions.length; i += 3) {
        maxWorldZ = Math.max(maxWorldZ, meshSolid.center[1] + meshSolid.mesh.positions[i]!);
      }
      expect(maxWorldZ).toBeCloseTo(1.0474, 3);
    }

    // 4. QTO volume: symmetric bevel over 80x120x1000 mm has exact volume 0.0096 m³.
    const qto = measureElement(step2.model.elements, post);
    expect(qto?.values["qto.volume"]).toBeCloseTo(0.0096, 6);

    // 5. IFC export: emits IFCCOLUMN with a tessellated beveled solid containing 952.6 and 1047.4 mm Z coordinates.
    const exported = exportIfc({ model: step2.model, project: { id: "proj-984", name: "Timber Joint" }, timeStamp: "2026-12-30T00:00:00Z" });
    expect(exported.text).toContain("IFCCOLUMN");
    expect(exported.text).toContain("IFCTRIANGULATEDFACESET");
    expect(exported.text).toContain("952.6");
    expect(exported.text).toContain("1047.4");

    // 6. Rechecks automatically when either member moves!
    const moved = allPeers(() => executeCommand(step2.model, { type: "move_elements", ids: ["post-1"], delta: { x: 0, y: 100 } }));
    expect(moved.ok).toBe(true);
    if (moved.ok) {
      const movedFindings = evaluateClashes(moved.model, { ...junctionConfig, scope: "touched" }, ["post-1"]);
      expect(movedFindings.length).toBeGreaterThan(0);
      expect(movedFindings[0]!.message).toMatch(/gap of 79.*mm|coverage|part/i);
    }

    // 7. Clearing the head cut restores the flat square head and re-exposes the 47.4 mm mismatch.
    const cleared = allPeers(() => executeCommand(step2.model, { type: "set_column_head_cut", columnId: "post-1", headCut: null }));
    expect(cleared.ok).toBe(true);
    if (cleared.ok) {
      expect(evaluateClashes(cleared.model, junctionConfig)).toHaveLength(2);
    }
  });

  it("bevels a rotated post cleanly under a sloped native timber beam", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const postId = building.column(ctx, {
          id: "rot-post",
          level: "L1",
          at: { x: mm(0), y: mm(0) },
          width: mm(100),
          depth: mm(140),
          height: mm(1000),
          rotationDeg: 30,
          columnMaterial: "timber",
        });
        const beamId = building.beam(ctx, {
          id: "sloped-rafter",
          level: "L1",
          from: { x: mm(0), y: mm(-500) },
          to: { x: mm(0), y: mm(500) },
          width: mm(200),
          depth: mm(160),
          startOffset: mm(910),
          endOffset: mm(1410),
        });
        const jointId = building.memberJoint(ctx, {
          id: "rot-joint",
          lowerId: postId,
          upperId: beamId,
          kind: "flush_bearing",
          tolerance: mm(2),
        });
        ctx.report("before", building.verifyMemberJoint(ctx, jointId));
        building.applyMemberJoint(ctx, { jointId, mode: "bevel" });
        ctx.report("after", building.verifyMemberJoint(ctx, jointId));
      },
    });
    const res = await applyScript(emptyMetricModel(), script);
    expect((res.reports.before as { ok: boolean }).ok).toBe(false);
    const after = res.reports.after as { ok: boolean; maxGapMm: number; maxOverlapMm: number };
    expect(after.ok).toBe(true);
    expect(after.maxGapMm).toBeCloseTo(0, 2);
    expect(after.maxOverlapMm).toBeCloseTo(0, 2);
    expect(evaluateClashes(res.model, junctionConfig)).toEqual([]);
  });

  it("defines, verifies, previews, and models a shoulder notch joint with exact 3D, QTO, and IFC geometry", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const postId = building.column(ctx, {
          id: "notched-post",
          level: "L1",
          at: { x: mm(0), y: mm(0) },
          width: mm(120),
          depth: mm(120),
          height: mm(1200),
          columnMaterial: "timber",
        });
        // Beam sits on the y+ half of the post (y from 0 to 60 mm), underside at Z = 1050 mm (top at 1200 mm, depth 150 mm).
        const beamId = building.beam(ctx, {
          id: "tie-beam",
          level: "L1",
          from: { x: mm(-400), y: mm(30) },
          to: { x: mm(400), y: mm(30) },
          width: mm(60),
          depth: mm(150),
          baseOffset: mm(1200),
        });
        const jointId = building.memberJoint(ctx, {
          id: "notch-joint",
          lowerId: postId,
          upperId: beamId,
          kind: "notch",
          lowerFace: "notch_seat",
          upperFace: "underside",
          notch: { side: "y+", width: mm(60), depth: mm(150) },
          tolerance: mm(2),
        });
        ctx.report("before", building.verifyMemberJoint(ctx, jointId));
        ctx.report("preview", building.previewMemberJoint(ctx, { jointId }));
        building.applyMemberJoint(ctx, { jointId });
        ctx.report("after", building.verifyMemberJoint(ctx, jointId));
      },
    });
    const res = await applyScript(emptyMetricModel(), script);
    const before = res.reports.before as { ok: boolean; findings: { issue: string; message: string }[] };
    expect(before.ok).toBe(false);
    expect(before.findings[0]?.issue).toBe("notch");
    expect(before.findings[0]?.message).toMatch(/not notched yet/i);

    const after = res.reports.after as { ok: boolean; coverage: string; maxGapMm: number; maxOverlapMm: number };
    expect(after.ok).toBe(true);
    expect(after.coverage).toBe("full");
    expect(after.maxGapMm).toBeCloseTo(0, 3);
    expect(after.maxOverlapMm).toBeCloseTo(0, 3);
    expect(evaluateClashes(res.model, junctionConfig)).toEqual([]);

    const post = res.model.elements["notched-post"] as Column;
    // Kernel solid has 2 disjoint upright pieces (cheek + seat).
    expect(elementSolid(res.model, post, 0, "check")!.pieces).toHaveLength(2);
    // Exact volume: (120*60*1200 + 120*60*1050) mm³ = 0.0162 m³.
    expect(measureElement(res.model.elements, post)?.values["qto.volume"]).toBeCloseTo(0.0162, 6);
    // 3D viewer renders mesh solid, IFC exports cleanly.
    expect(elementSolids(post, undefined, res.model)[0]?.shape).toBe("mesh");
    expect(exportIfc({ model: res.model, project: { id: "proj-notch", name: "Notch Joint" }, timeStamp: "2026-12-30T00:00:00Z" }).text).toContain("IFCCOLUMN");
  });

  it("verifies deliberate clearance joints, separately specified connector joints, and beam-to-rafter crossings", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const postClr = building.column(ctx, {
          id: "post-clr",
          level: "L1",
          at: { x: mm(0), y: mm(0) },
          width: mm(100),
          depth: mm(100),
          height: mm(1000),
          columnMaterial: "timber",
        });
        const beamAbove = building.beam(ctx, {
          id: "beam-clr",
          level: "L1",
          from: { x: mm(-500), y: mm(0) },
          to: { x: mm(500), y: mm(0) },
          width: mm(120),
          depth: mm(200),
          baseOffset: mm(1225), // underside at 1025 mm -> 25 mm clearance
        });
        const clrJoint = building.memberJoint(ctx, {
          id: "clr-joint",
          lowerId: postClr,
          upperId: beamAbove,
          kind: "clearance",
          clearance: mm(25),
          tolerance: mm(2),
        });
        const connJoint = building.memberJoint(ctx, {
          id: "conn-joint",
          lowerId: postClr,
          upperId: beamAbove,
          kind: "connector",
          clearance: mm(25),
          connector: { specification: "Simpson BCS2-3/6 post cap" },
          tolerance: mm(2),
        });

        // Cross-member beam under a sloped rafter beam (beam-to-rafter crossing).
        const crossBeam = building.beam(ctx, {
          id: "cross-beam",
          level: "L1",
          from: { x: mm(1500), y: mm(0) },
          to: { x: mm(2500), y: mm(0) },
          width: mm(100),
          depth: mm(200),
          baseOffset: mm(1200), // top at 1200 mm
        });
        const rafterBeam = building.beam(ctx, {
          id: "crossing-rafter",
          level: "L1",
          from: { x: mm(2000), y: mm(-500) },
          to: { x: mm(2000), y: mm(500) },
          width: mm(80),
          depth: mm(160),
          startOffset: mm(1160), // underside at y=0 is 1200 mm, slope 0.4 along y -> +-20 mm across 100 mm beam width
          endOffset: mm(1560),
        });
        const crossJoint = building.memberJoint(ctx, {
          id: "cross-joint",
          lowerId: crossBeam,
          upperId: rafterBeam,
          kind: "flush_bearing",
          lowerFace: "top",
          upperFace: "underside",
          tolerance: mm(2),
        });

        ctx.report("clr", building.verifyMemberJoint(ctx, clrJoint));
        ctx.report("conn", building.verifyMemberJoint(ctx, connJoint));
        ctx.report("cross", building.verifyMemberJoint(ctx, crossJoint));
      },
    });
    const res = await applyScript(emptyMetricModel(), script);
    expect((res.reports.clr as { ok: boolean }).ok).toBe(true);
    expect((res.reports.conn as { ok: boolean; connectorSpecification: string }).ok).toBe(true);
    expect((res.reports.conn as { connectorSpecification: string }).connectorSpecification).toBe("Simpson BCS2-3/6 post cap");
    const cross = res.reports.cross as { ok: boolean; maxGapMm: number; maxOverlapMm: number; coverage: string };
    expect(cross.ok).toBe(false);
    expect(cross.coverage).toBe("partial");
    expect(cross.maxGapMm).toBeCloseTo(20, 1);
    expect(cross.maxOverlapMm).toBeCloseTo(20, 1);
  });

  it("enforces refusals for older peers, invalid cuts, missing connector parts, gable ridges, and unknown options", async () => {
    const m = twoLevels();
    m.ok({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });
    m.ok({
      type: "create_element",
      kind: "column",
      elementId: "p",
      levelId: "L1",
      material: "timber",
      placement: { kind: "point", position: { x: 0, y: 0 } },
      size: { widthMm: 80, depthMm: 120, heightMm: 1000 },
    });
    m.ok({
      type: "create_element",
      kind: "architecture.roof",
      elementId: "gable",
      levelId: "L1",
      placement: { kind: "area", outline: [{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: 100 }, { x: -100, y: 100 }] },
      size: { thicknessMm: 160 },
      values: { "architecture.base_offset_mm": 980, "architecture.roof_form": "gable", "architecture.slope_direction_deg": 90, "architecture.slope_rise": 0.5 },
    });

    // Older peer without COLUMNS_HEAD_CUT_FEATURE must refuse set_column_head_cut.
    const older = withUpgradePolicy(
      (feature) => feature !== COLUMNS_HEAD_CUT_FEATURE,
      () => executeCommand(m.head, { type: "set_column_head_cut", columnId: "p", headCut: { kind: "bevel", riseX: 0, riseY: 0.5 } } as Command),
    );
    expect(older.ok).toBe(false);
    if (!older.ok) expect(older.error.message).toMatch(/older version/i);

    // Bevel too steep or notch wider than column is refused.
    const tooSteep = allPeers(() => executeCommand(m.head, { type: "set_column_head_cut", columnId: "p", headCut: { kind: "bevel", riseX: 0, riseY: 10 } } as Command));
    expect(tooSteep.ok).toBe(false);
    const tooWide = allPeers(() => executeCommand(m.head, { type: "set_column_head_cut", columnId: "p", headCut: { kind: "notch", side: "y+", widthMm: 120, depthMm: 100 } } as Command));
    expect(tooWide.ok).toBe(false);

    // Clearance joint with 0 clearance, notch without dimensions, connector without spec are refused.
    expect(m.submit({ type: "struct.create_column_head_contact", id: "bad-clr", columnId: "p", targetId: "gable", jointKind: "clearance", clearanceMm: 0 }).ok).toBe(false);
    expect(m.submit({ type: "struct.create_column_head_contact", id: "bad-notch", columnId: "p", targetId: "gable", jointKind: "notch" }).ok).toBe(false);
    expect(m.submit({ type: "struct.create_column_head_contact", id: "bad-conn", columnId: "p", targetId: "gable", jointKind: "connector" }).ok).toBe(false);

    // Single-plane bevel preview under a two-slope gable ridge is cleanly refused.
    const ridgeScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        ctx.report("ridgePreview", building.previewMemberJoint(ctx, { columnId: "p", targetId: "gable", mode: "bevel" }));
      },
    });
    const ridgeRes = await applyScript(m.head, ridgeScript);
    const ridgePreview = ridgeRes.reports.ridgePreview as { ok: boolean; reason: string };
    expect(ridgePreview.ok).toBe(false);
    expect(ridgePreview.reason).toMatch(/changes slope|ridge/i);
  });
});
