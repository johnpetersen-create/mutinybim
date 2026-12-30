/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE,
  canonicalJson, kindRowOf, signedPolygonArea, tiltedZ,
} from "@permitzip/bim-kernel";
import { detectRafterInsulationBays, type RafterInsulationBaysPreview } from "@permitzip/bim-pack-architecture";
import { skylightCommand, withSkylights } from "../../bim-pack-structural/__tests__/fixtures/roof-skylight-pack";
import { element, twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { building, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();
const { mm } = units;
const pt = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

function rafter(
  m: Log,
  elementId: string,
  x: number,
  opts: { widthMm?: number; depthMm?: number; y0?: number; y1?: number; startOffsetMm?: number; endOffsetMm?: number; dx?: number } = {},
) {
  const widthMm = opts.widthMm ?? 80;
  const depthMm = opts.depthMm ?? 250;
  const y0 = opts.y0 ?? 0;
  const y1 = opts.y1 ?? 2400;
  const dx = opts.dx ?? 0;
  const startOffsetMm = opts.startOffsetMm ?? (500 + y0 * 0.75);
  const endOffsetMm = opts.endOffsetMm ?? (500 + y1 * 0.75);
  const start = { x, y: y0 };
  const end = { x: x + dx, y: y1 };
  m.ok({
    type: "create_element", kind: "beam", levelId: "L2", elementId,
    size: { widthMm, depthMm },
    placement: { kind: "line", start, end },
  });
  m.ok({
    type: "set_element_placement", elementId,
    placement: { kind: "line", levelId: "L2", start, end, startOffsetMm, endOffsetMm, lateral: "center", vertical: "top" },
  });
}

function transverseBeam(
  m: Log,
  elementId: string,
  y: number,
  x0: number,
  x1: number,
  opts: { widthMm?: number; depthMm?: number; offsetMm?: number } = {},
) {
  const widthMm = opts.widthMm ?? 80;
  const depthMm = opts.depthMm ?? 250;
  const offsetMm = opts.offsetMm ?? (500 + y * 0.75);
  const start = { x: x0, y };
  const end = { x: x1, y };
  m.ok({
    type: "create_element", kind: "beam", levelId: "L2", elementId,
    size: { widthMm, depthMm },
    placement: { kind: "line", start, end },
  });
  m.ok({
    type: "set_element_placement", elementId,
    placement: { kind: "line", levelId: "L2", start, end, startOffsetMm: offsetMm, endOffsetMm: offsetMm, lateral: "center", vertical: "top" },
  });
}

function pitchedRoof(
  m: Log,
  opts: {
    form?: "shed" | "gable" | "hip";
    x0?: number;
    x1?: number;
    y0?: number;
    y1?: number;
    slopeRise?: number;
    slopeDirectionDeg?: number;
    baseOffsetMm?: number;
    holes?: readonly (readonly { x: number; y: number }[])[];
  } = {},
) {
  const x0 = opts.x0 ?? -200;
  const x1 = opts.x1 ?? 1800;
  const y0 = opts.y0 ?? 0;
  const y1 = opts.y1 ?? 2400;
  m.ok({
    type: "create_element",
    kind: "architecture.roof",
    levelId: "L2",
    elementId: "roof",
    placement: {
      kind: "area",
      outline: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
      ...(opts.holes ? { holes: opts.holes.map(ring => [...ring]) } : {}),
    },
    values: {
      "architecture.roof_form": opts.form ?? "shed",
      "architecture.slope_rise": opts.slopeRise ?? 0.75,
      "architecture.slope_direction_deg": opts.slopeDirectionDeg ?? 90,
      "architecture.base_offset_mm": opts.baseOffsetMm ?? 650,
    },
  });
}

async function runReport<T>(
  m: Log,
  run: (ctx: ScriptContext) => T,
  reads: Parameters<typeof sliceModel>[1] = { all: true },
): Promise<{ readonly value: T; readonly batchCount: number }> {
  let captured!: T;
  const script = defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      captured = run(ctx);
      ctx.report("preview", { ok: true });
    },
  });
  const slice = sliceModel(m.head, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE]);
  const out = await runScript(script, { slice, values: {}, scriptHash: "sha256:rafter-bays" });
  return { value: captured, batchCount: out.kind === "edits" ? out.batches.length : 0 };
}

async function runEdits(
  m: Log,
  run: (ctx: ScriptContext) => void,
  reads: Parameters<typeof sliceModel>[1] = { all: true },
) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run });
  const slice = sliceModel(m.head, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE]);
  const out = await runScript(script, { slice, values: {}, scriptHash: "sha256:rafter-bays-edit" });
  if (out.kind !== "edits" || out.batches.length !== 1) throw new Error(`Expected one edit batch, got ${out.kind}`);
  return out.batches[0]!;
}

describe("detect candidate insulation bays on a selected roof face (#1135)", () => {
  it("projects three unequally spaced parallel rafters onto a pitched face, uses actual inner faces, stays read-only, and hands off cleanly to #1134", async () => {
    const m = twoLevels();
    pitchedRoof(m, { x0: -200, x1: 1800, y0: 0, y1: 2400 });
    // Deliberately unsorted creation order + unequal widths & unequal center-to-center spacing:
    // r-mid: x=620, w=120 -> faces [560, 680]
    // r-right: x=1450, w=100 -> faces [1400, 1500]
    // r-left: x=0, w=80 -> faces [-40, 40]
    // Expected actual clear widths:
    //   Bay 0 (r-left .. r-mid): 560 - 40 = 520 mm (nominal c/c = 620 mm)
    //   Bay 1 (r-mid .. r-right): 1400 - 680 = 720 mm (nominal c/c = 830 mm)
    rafter(m, "r-mid", 620, { widthMm: 120 });
    rafter(m, "r-right", 1450, { widthMm: 100 });
    rafter(m, "r-left", 0, { widthMm: 80 });

    const before = canonicalJson(m.head);
    const { value: preview, batchCount } = await runReport<RafterInsulationBaysPreview>(m, ctx =>
      building.rafterInsulationBays(ctx, { roof: "roof" }),
    );

    // Strictly read-only: zero edit batches and identical model state.
    expect(batchCount).toBe(0);
    expect(canonicalJson(m.head)).toBe(before);

    expect(preview.roof).toBe("roof");
    expect(preview.facetIndex).toBe(0);
    expect(preview.rafters).toEqual(["r-left", "r-mid", "r-right"]);
    expect(preview.bays).toHaveLength(2);
    expect(preview.candidates).toHaveLength(2);
    expect(preview.needsReview).toHaveLength(0);

    const [bay0, bay1] = preview.candidates;
    expect(bay0!.rafters).toEqual(["r-left", "r-mid"]);
    expect(bay0!.clearWidthMm).toBeCloseTo(520, 6);
    expect(bay0!.clearLengthMm).toBeCloseTo(3000, 6); // 2400 run * hypot(1, 0.75) = 3000 along slope
    expect(bay0!.availableDepthMm).toBeCloseTo(200, 6); // 250 vertical * 0.8 = 200 normal
    expect(bay0!.startBoundary.source).toBe("roof_edge");
    expect(bay0!.endBoundary.source).toBe("roof_edge");
    expect(bay0!.placement).toBeDefined();

    expect(bay1!.rafters).toEqual(["r-mid", "r-right"]);
    expect(bay1!.clearWidthMm).toBeCloseTo(720, 6);
    expect(bay1!.clearLengthMm).toBeCloseTo(3000, 6);
    expect(bay1!.placement).toBeDefined();

    // Pass accepted unambiguous candidate directly to #1134 single-bay command.
    const batch = await runEdits(m, ctx => {
      const p = building.rafterInsulationBays(ctx, { roof: "roof" });
      building.rafterInsulation(ctx, {
        ...p.candidates[0]!.placement!,
        id: "bay-0-ins",
        thickness: mm(160),
        material: "architecture.batt_insulation",
      });
    });
    m.ok(batch);

    const ins = element(m.head, "bay-0-ins");
    expect(ins.kind).toBe("architecture.rafter_insulation");
    const solid = kindRowOf(ins.kind)?.solid?.(ins, { elements: m.head.elements, floorMm: 0 });
    if (solid?.form !== "prisms") throw new Error("Expected prism solid");
    const b = solid.blocks[0]!;
    // Volume: 0.520 m * 3.000 m * 0.160 m = 0.2496 m³.
    expect(Math.abs(signedPolygonArea(b.outline)) * (b.z1 - b.z0) / 1e9).toBeCloseTo(0.2496, 6);

    // Re-running detection flags Bay 0 as already insulated while keeping Bay 1 as candidate.
    const after = detectRafterInsulationBays(m.head.elements, { roof: "roof" });
    expect(after.candidates.map(c => c.rafters)).toEqual([["r-mid", "r-right"]]);
    expect(after.needsReview).toHaveLength(1);
    expect(after.needsReview[0]!.reasons.map(r => r.code)).toContain("existing_insulation");
    expect(after.needsReview[0]!.reasons[0]!.elementIds).toEqual(["bay-0-ins"]);
  });

  it("flags a missing end boundary as needs_review and leaves the model unchanged", async () => {
    const m = twoLevels();
    // Roof continues to y=5000 while rafters stop at y=2400 with no ridge beam, header, or explicit endEdge.
    pitchedRoof(m, { x0: -200, x1: 1800, y0: 0, y1: 5000 });
    rafter(m, "r1", 0, { y0: 0, y1: 2400 });
    rafter(m, "r2", 680, { y0: 0, y1: 2400 });
    rafter(m, "r3", 1480, { y0: 0, y1: 2400 });

    const before = canonicalJson(m.head);
    const { value: preview, batchCount } = await runReport(m, ctx =>
      building.rafterInsulationBays(ctx, { roof: "roof" }),
    );
    expect(batchCount).toBe(0);
    expect(canonicalJson(m.head)).toBe(before);

    expect(preview.candidates).toHaveLength(0);
    expect(preview.needsReview).toHaveLength(2);
    for (const bay of preview.needsReview) {
      expect(bay.startBoundary.source).toBe("roof_edge");
      expect(bay.endBoundary.source).toBe("missing");
      expect(bay.placement).toBeUndefined();
      expect(bay.reasons.map(r => r.code)).toContain("missing_end_boundary");
    }

    // Supplying an explicit endEdge resolves both bays into valid candidates accepted by #1134.
    const resolved = await runReport(m, ctx =>
      building.rafterInsulationBays(ctx, {
        roof: "roof",
        startEdge: [pt(-100, 400), pt(1600, 400)],
        endEdge: [pt(-100, 2000), pt(1600, 2000)],
      }),
    );
    expect(resolved.value.candidates).toHaveLength(2);
    expect(resolved.value.candidates[0]!.clearWidthMm).toBeCloseTo(600, 6);
    expect(resolved.value.candidates[1]!.clearWidthMm).toBeCloseTo(720, 6);
    expect(resolved.value.candidates[0]!.clearLengthMm).toBeCloseTo(2000, 6);
    expect(resolved.value.candidates[0]!.startBoundary.source).toBe("explicit");
    expect(resolved.value.candidates[0]!.endBoundary.source).toBe("explicit");

    // Passing accepted candidate to #1134 succeeds.
    m.ok(await runEdits(m, ctx => {
      building.rafterInsulation(ctx, {
        ...resolved.value.candidates[0]!.placement!,
        id: "explicit-bay",
        thickness: mm(160),
        material: "architecture.batt_insulation",
      });
    }));
    expect(element(m.head, "explicit-bay").kind).toBe("architecture.rafter_insulation");
  });

  it("uses transverse end framing (ridge/eave beams) as unambiguous boundaries without flagging them as obstructions", async () => {
    const m = twoLevels();
    pitchedRoof(m, { x0: -200, x1: 1800, y0: 0, y1: 5000 });
    rafter(m, "r1", 0, { y0: 0, y1: 2400 });
    rafter(m, "r2", 680, { y0: 0, y1: 2400 });
    // Ridge beam centered at y=2400, width 80 -> inner face at y=2360 closes the bay cleanly.
    transverseBeam(m, "ridge", 2400, -100, 1000, { widthMm: 80, depthMm: 250 });

    const preview = detectRafterInsulationBays(m.head.elements, { roof: "roof" });
    expect(preview.candidates).toHaveLength(1);
    const bay = preview.candidates[0]!;
    expect(bay.startBoundary.source).toBe("roof_edge");
    expect(bay.endBoundary.source).toBe("framing_boundary");
    expect(bay.endBoundary.elementId).toBe("ridge");
    expect(bay.clearWidthMm).toBeCloseTo(600, 6);
    expect(bay.clearLengthMm).toBeCloseTo(2360 * 1.25, 4);

    // Passes straight into #1134 without clashing against the ridge beam!
    m.ok(await runEdits(m, ctx => {
      building.rafterInsulation(ctx, {
        ...bay.placement!,
        id: "to-ridge",
        thickness: mm(160),
        material: "architecture.batt_insulation",
      });
    }));
    expect(element(m.head, "to-ridge").kind).toBe("architecture.rafter_insulation");
  });

  it("flags framing obstructions (collar ties / blocking) and roof openings (holes + hosted skylights) without filling through them or blocking clear sibling bays", async () => {
    const m = twoLevels();
    // Native roof opening in bay 1 (x: 900..1100, y: 1000..1400).
    pitchedRoof(m, {
      x0: -200, x1: 2600, y0: 0, y1: 2400,
      holes: [[{ x: 900, y: 1000 }, { x: 1100, y: 1000 }, { x: 1100, y: 1400 }, { x: 900, y: 1400 }]],
    });
    rafter(m, "r1", 0);    // inner right: 40
    rafter(m, "r2", 680);  // bay 0: 40..640 (600 mm)
    rafter(m, "r3", 1360); // bay 1: 720..1320 (600 mm) -> has roof hole
    rafter(m, "r4", 2040); // bay 2: 1400..2000 (600 mm) -> clear!

    // Framing obstruction (blocking beam) strictly inside bay 0 at y=1200.
    transverseBeam(m, "blocking-0", 1200, 40, 640, { widthMm: 80, depthMm: 200 });
    // Separated beam high above the roof over bay 2 must NOT falsely obstruct bay 2.
    transverseBeam(m, "above-roof", 1200, 1400, 2000, { widthMm: 80, depthMm: 100, offsetMm: 2500 });

    const before = canonicalJson(m.head);
    const { value: preview, batchCount } = await runReport(m, ctx =>
      building.rafterInsulationBays(ctx, { roof: "roof" }),
    );
    expect(batchCount).toBe(0);
    expect(canonicalJson(m.head)).toBe(before);

    expect(preview.bays).toHaveLength(3);
    // Bay 0: framing obstruction
    expect(preview.bays[0]!.status).toBe("needs_review");
    expect(preview.bays[0]!.placement).toBeUndefined();
    expect(preview.bays[0]!.reasons.map(r => r.code)).toContain("framing_obstruction");
    expect(preview.bays[0]!.reasons[0]!.elementIds).toEqual(["blocking-0"]);
    // Bay 1: roof opening
    expect(preview.bays[1]!.status).toBe("needs_review");
    expect(preview.bays[1]!.placement).toBeUndefined();
    expect(preview.bays[1]!.reasons.map(r => r.code)).toContain("roof_opening");
    // Bay 2: completely clear candidate!
    expect(preview.bays[2]!.status).toBe("candidate");
    expect(preview.bays[2]!.placement).toBeDefined();

    // Also test a hosted skylight void via HOST_VOID_POINT on bay 2.
    withSkylights(() => {
      m.ok(skylightCommand("sky-2", "roof", "L2", { x: 1700, y: 1200 }, 300, 300));
      const withSky = detectRafterInsulationBays(m.head.elements, { roof: "roof" });
      expect(withSky.bays[2]!.status).toBe("needs_review");
      expect(withSky.bays[2]!.reasons.map(r => r.code)).toContain("roof_opening");
      expect(withSky.bays[2]!.reasons[0]!.elementIds).toEqual(["sky-2"]);
    });

    // Clear bay 2 on a roof with a skylight in bay 1 still passes #1134!
    withSkylights(() => {
      const m2 = twoLevels();
      pitchedRoof(m2, { x0: -200, x1: 1800, y0: 0, y1: 2400 });
      rafter(m2, "a", 0);
      rafter(m2, "b", 680);
      rafter(m2, "c", 1360);
      m2.ok(skylightCommand("sky-1", "roof", "L2", { x: 1020, y: 1200 }, 300, 300));
      const p = detectRafterInsulationBays(m2.head.elements, { roof: "roof" });
      expect(p.candidates.map(b => b.rafters)).toEqual([["a", "b"]]);
      expect(p.needsReview.map(b => b.rafters)).toEqual([["b", "c"]]);
      expect(p.needsReview[0]!.reasons[0]!.elementIds).toEqual(["sky-1"]);
      const batch = m2.ok({
        type: "create_element",
        kind: "architecture.rafter_insulation",
        elementId: "clear-next-to-sky",
        levelId: "L2",
        placement: { kind: "area", outline: [...p.candidates[0]!.outline!] },
        values: {
          "architecture.roof_id": "roof",
          "architecture.facet_index": 0,
          "architecture.rafter_a": "a",
          "architecture.rafter_b": "b",
          "architecture.insulation_thickness_mm": 160,
          "material.id": "architecture.batt_insulation",
        },
      });
      expect(batch.elements.map(e => e.id)).toEqual(["clear-next-to-sky"]);
    });
  });

  it("handles gable facets, skewed rafters, tapered hip edges, rotated slopes, and read-scope guards", async () => {
    // 1. Gable requires facetIndex and isolates rafters to the selected facet.
    const gable = twoLevels();
    pitchedRoof(gable, { form: "gable", x0: -200, x1: 1200, y0: 0, y1: 4800, slopeRise: 0.75 });
    // Facet 0: y=0..2400 rising +y; Facet 1: y=2400..4800 falling +y (rising -y).
    rafter(gable, "g0-a", 0, { y0: 0, y1: 2400 });
    rafter(gable, "g0-b", 680, { y0: 0, y1: 2400 });
    rafter(gable, "g1-a", 0, { y0: 2400, y1: 4800, startOffsetMm: 2300, endOffsetMm: 500 });
    rafter(gable, "g1-b", 680, { y0: 2400, y1: 4800, startOffsetMm: 2300, endOffsetMm: 500 });

    expect(() => detectRafterInsulationBays(gable.head.elements, { roof: "roof" })).toThrow(/facetIndex/i);
    const f0 = detectRafterInsulationBays(gable.head.elements, { roof: "roof", facetIndex: 0 });
    expect(f0.rafters).toEqual(["g0-a", "g0-b"]);
    expect(f0.candidates).toHaveLength(1);
    expect(f0.candidates[0]!.placement!.facetIndex).toBe(0);
    gable.ok(await runEdits(gable, ctx => {
      building.rafterInsulation(ctx, {
        ...f0.candidates[0]!.placement!,
        id: "gable-bay-0",
        thickness: mm(160),
        material: "architecture.batt_insulation",
      });
    }));
    expect(element(gable.head, "gable-bay-0").kind).toBe("architecture.rafter_insulation");

    // 2. Non-parallel/skewed rafter is flagged and never silently bridged over.
    const skewed = twoLevels();
    pitchedRoof(skewed, { x0: -200, x1: 1800, y0: 0, y1: 2400 });
    rafter(skewed, "s1", 0);
    rafter(skewed, "s2", 680, { dx: 120 });
    rafter(skewed, "s3", 1480);
    const skewedPreview = detectRafterInsulationBays(skewed.head.elements, { roof: "roof" });
    expect(skewedPreview.excludedRafters.map(e => e.id)).toContain("s2");
    expect(skewedPreview.candidates).toHaveLength(0);
    expect(skewedPreview.needsReview).toHaveLength(1);
    expect(skewedPreview.needsReview[0]!.reasons.map(r => r.code)).toContain("framing_obstruction");
    expect(skewedPreview.needsReview[0]!.reasons[0]!.elementIds).toContain("s2");

    // 3. Tapered hip roof facet edge flags unclear_end_boundary unless explicit endEdge is given.
    const hip = twoLevels();
    pitchedRoof(hip, { form: "hip", x0: 0, x1: 4000, y0: 0, y1: 2400, slopeRise: 0.75 });
    rafter(hip, "h1", 400, { y0: 0, y1: 1200 });
    rafter(hip, "h2", 1080, { y0: 0, y1: 1200 });
    const hipPreview = detectRafterInsulationBays(hip.head.elements, { roof: "roof", facetIndex: 0 });
    expect(hipPreview.candidates).toHaveLength(0);
    expect(hipPreview.needsReview).toHaveLength(1);
    expect(hipPreview.needsReview[0]!.reasons.map(r => r.code)).toContain("unclear_end_boundary");

    // 4. Rotated pitched roof (37° slope direction) hands off cleanly to #1134 within rounding tolerance.
    const rot = twoLevels();
    const deg = 37;
    const rad = (deg * Math.PI) / 180;
    const ux = Math.cos(rad), uy = Math.sin(rad);
    const ax = uy, ay = -ux;
    const rotPt = (a: number, s: number) => ({ x: Math.round((ax * a + ux * s) * 1000) / 1000, y: Math.round((ay * a + uy * s) * 1000) / 1000 });
    rot.ok({
      type: "create_element", kind: "architecture.roof", levelId: "L2", elementId: "roof",
      placement: { kind: "area", outline: [rotPt(-200, 0), rotPt(1600, 0), rotPt(1600, 2400), rotPt(-200, 2400)] },
      values: { "architecture.roof_form": "shed", "architecture.slope_rise": 0.75, "architecture.slope_direction_deg": deg, "architecture.base_offset_mm": 650 },
    });
    for (const [id, coord, widthMm] of [["rr1", 0, 80], ["rr2", 680, 80], ["rr3", 1420, 100]] as const) {
      const start = rotPt(coord, 0), end = rotPt(coord, 2400);
      rot.ok({ type: "create_element", kind: "beam", levelId: "L2", elementId: id, size: { widthMm, depthMm: 250 }, placement: { kind: "line", start, end } });
      rot.ok({ type: "set_element_placement", elementId: id, placement: { kind: "line", levelId: "L2", start, end, startOffsetMm: 500, endOffsetMm: 2300, lateral: "center", vertical: "top" } });
    }
    const rotPreview = detectRafterInsulationBays(rot.head.elements, { roof: "roof" });
    expect(rotPreview.notes).toEqual([]);
    expect(rotPreview.excludedRafters).toEqual([]);
    expect(rotPreview.needsReview).toEqual([]);
    expect(rotPreview.candidates).toHaveLength(2);
    expect(rotPreview.candidates[0]!.clearWidthMm).toBeCloseTo(600, 2);
    expect(rotPreview.candidates[1]!.clearWidthMm).toBeCloseTo(650, 2);
    rot.ok(await runEdits(rot, ctx => {
      building.rafterInsulation(ctx, {
        ...rotPreview.candidates[1]!.placement!,
        id: "rot-bay-1",
        thickness: mm(160),
        material: "architecture.batt_insulation",
      });
    }));
    const rotIns = element(rot.head, "rot-bay-1");
    const rotSolid = kindRowOf(rotIns.kind)?.solid?.(rotIns, { elements: rot.head.elements, floorMm: 0 });
    if (rotSolid?.form !== "prisms") throw new Error("Expected rotated bay solid");
    const b0 = rotSolid.blocks[0]!;
    expect(b0.outline.every(p => Math.abs(tiltedZ(b0.z1, b0.tilt1, p) - tiltedZ(b0.z0, b0.tilt0, p) - 200) < 0.01)).toBe(true);

    // 5. Partial read slice without required kinds throws ScriptReadError.
    await expect(runReport(gable, ctx => building.rafterInsulationBays(ctx, { roof: "roof", facetIndex: 0 }), { levels: true, ids: ["roof"] }))
      .rejects.toThrow(/reads\.kinds/);
  });

  it("flags explicit non-parallel, unsized, overlapping, or mismatched-underside rafters as needs_review without mutating state", async () => {
    // Explicit 2-rafter non-parallel pair -> needs_review with non_parallel_rafters.
    const m = twoLevels();
    pitchedRoof(m, { x0: -200, x1: 1800, y0: 0, y1: 2400 });
    rafter(m, "a", 0);
    rafter(m, "skew", 680, { dx: 100 });
    const before = canonicalJson(m.head);
    const nonParallel = detectRafterInsulationBays(m.head.elements, { roof: "roof", rafters: ["a", "skew"] });
    expect(canonicalJson(m.head)).toBe(before);
    expect(nonParallel.candidates).toHaveLength(0);
    expect(nonParallel.needsReview).toHaveLength(1);
    expect(nonParallel.needsReview[0]!.reasons.map(r => r.code)).toContain("non_parallel_rafters");

    // Overlapping rafters -> no_clear_gap.
    const ov = twoLevels();
    pitchedRoof(ov, { x0: -200, x1: 1800, y0: 0, y1: 2400 });
    rafter(ov, "o1", 0, { widthMm: 100 });
    rafter(ov, "o2", 80, { widthMm: 100 });
    const ovRes = detectRafterInsulationBays(ov.head.elements, { roof: "roof" });
    expect(ovRes.candidates).toHaveLength(0);
    expect(ovRes.needsReview[0]!.reasons.map(r => r.code)).toContain("no_clear_gap");

    // Mismatched underside heights -> mismatched_underside.
    const mis = twoLevels();
    pitchedRoof(mis, { x0: -200, x1: 1800, y0: 0, y1: 2400 });
    rafter(mis, "m1", 0, { startOffsetMm: 500, endOffsetMm: 2300 });
    rafter(mis, "m2", 680, { startOffsetMm: 520, endOffsetMm: 2320 });
    const misRes = detectRafterInsulationBays(mis.head.elements, { roof: "roof" });
    expect(misRes.candidates).toHaveLength(0);
    expect(misRes.needsReview[0]!.reasons.map(r => r.code)).toContain("mismatched_underside");

    // Unsized display-only rafter -> invalid_rafter.
    const unsized = twoLevels();
    pitchedRoof(unsized, { x0: -200, x1: 1800, y0: 0, y1: 2400 });
    rafter(unsized, "u1", 0);
    rafter(unsized, "u2", 680);
    const rawU2 = element(unsized.head, "u2");
    if (rawU2.kind !== "beam") throw new Error("Expected beam");
    const { widthMm: _w, depthMm: _d, ...stripped } = rawU2;
    unsized.head = { ...unsized.head, elements: { ...unsized.head.elements, u2: stripped } };
    const unsizedRes = detectRafterInsulationBays(unsized.head.elements, { roof: "roof", rafters: ["u1", "u2"] });
    expect(unsizedRes.candidates).toHaveLength(0);
    expect(unsizedRes.needsReview[0]!.reasons.map(r => r.code)).toContain("invalid_rafter");
    expect(unsizedRes.excludedRafters.map(e => e.id)).toContain("u2");
  });

  it("handles flat roofs with bidirectional framing grids cleanly and executes the rafter-insulation-bays example", async () => {
    const flat = twoLevels();
    flat.ok({
      type: "create_element", kind: "architecture.roof", levelId: "L2", elementId: "roof",
      placement: { kind: "area", outline: [{ x: -200, y: 0 }, { x: 1600, y: 0 }, { x: 1600, y: 2400 }, { x: -200, y: 2400 }] },
      values: { "architecture.roof_form": "flat", "architecture.base_offset_mm": 300 },
    });
    // Two N-S beams and two E-W end beams at the same elevation -> ambiguous unless rafters or edges are given.
    for (const [id, start, end] of [
      ["ns1", { x: 0, y: 0 }, { x: 0, y: 2400 }],
      ["ns2", { x: 680, y: 0 }, { x: 680, y: 2400 }],
      ["ew1", { x: -100, y: 0 }, { x: 800, y: 0 }],
      ["ew2", { x: -100, y: 2400 }, { x: 800, y: 2400 }],
    ] as const) {
      flat.ok({ type: "create_element", kind: "beam", levelId: "L2", elementId: id, size: { widthMm: 80, depthMm: 250 }, placement: { kind: "line", start, end } });
    }
    const ambig = detectRafterInsulationBays(flat.head.elements, { roof: "roof" });
    expect(ambig.notes.map(n => n.code)).toContain("ambiguous_rafter_direction");
    expect(ambig.bays).toHaveLength(0);

    // Naming the rafters resolves direction and uses ew1/ew2 inner faces as framing boundaries!
    const clear = detectRafterInsulationBays(flat.head.elements, { roof: "roof", rafters: ["ns1", "ns2"] });
    expect(clear.candidates).toHaveLength(1);
    expect(clear.candidates[0]!.clearWidthMm).toBeCloseTo(600, 4);
    expect(clear.candidates[0]!.clearLengthMm).toBeCloseTo(2320, 4); // 2400 - 40 - 40
    expect(clear.candidates[0]!.startBoundary).toMatchObject({ source: "framing_boundary", elementId: "ew1" });
    expect(clear.candidates[0]!.endBoundary).toMatchObject({ source: "framing_boundary", elementId: "ew2" });

    // Run the shipped example script end-to-end.
    const example = (await import("../examples/rafter-insulation-bays")).default;
    const m = twoLevels();
    const slice = sliceModel(m.head, example.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE]);
    const out = await runScript(example, { slice, values: { placeAccepted: true }, scriptHash: "sha256:example" });
    expect(out.kind).toBe("edits");
    if (out.kind === "edits") {
      expect(out.batches).toHaveLength(1);
      m.ok(out.batches[0]!);
      const placed = Object.values(m.head.elements).filter(e => e.kind === "architecture.rafter_insulation");
      expect(placed).toHaveLength(1);
    }
  });
});
