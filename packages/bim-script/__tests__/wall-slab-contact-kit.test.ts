// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, HOST_VOID_POINT, KINDS_ADDON_SHAPES_FEATURE, lengthText,
  type BimElement,
} from "@permitzip/bim-kernel";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet } from "@permitzip/bim-kernel/packs";
import { ARCHITECTURE_PACK } from "@permitzip/bim-pack-architecture";
import { Log, twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import {
  building, checks, defineScript, runScript, searchReference, sliceModel, units,
  type ScriptContext, type WallSlabContactReport,
} from "../src";

installFirstPartyAddOns();

const { ft, in: inch, mm } = units;

async function run(
  m: Log,
  body: (ctx: ScriptContext) => void,
  reads: Parameters<typeof sliceModel>[1] = { levels: true, kinds: ["wall", "slab"] },
  packs?: PackSet,
) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: body });
  const slice = sliceModel(m.head, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE]);
  const out = await runScript(script, { slice, values: {}, scriptHash: "sha256:wall-slab-contact-416", ...(packs ? { packs } : {}) });
  if (out.kind === "edits") {
    for (const batch of out.batches) m.ok(batch);
  }
  return out;
}

describe("Issue #416: checks.wallSlabContact script kit integration", () => {
  it("evaluates single and batch requirements in metric and imperial display units", async () => {
    const m = twoLevels();
    m.ok({ type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" });
    m.ok({ type: "update_level", levelId: "L2", elevationMm: 3500 });

    // Create slab [0, 6000] x [0, 4000] with opening [1500, 3000] x [500, 1500]
    m.ok({
      type: "create_element", kind: "slab", levelId: "L1", elementId: "slab-1",
      size: { thicknessMm: 200 },
      placement: {
        kind: "area",
        outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }],
        holes: [[{ x: 1500, y: 500 }, { x: 3000, y: 500 }, { x: 3000, y: 1500 }, { x: 1500, y: 1500 }]],
      },
    });
    // Wall A: fully supported [500, 5500] at y=3000
    m.ok({
      type: "create_element", kind: "wall", levelId: "L1", elementId: "wall-supported",
      placement: { kind: "line", start: { x: 500, y: 3000 }, end: { x: 5500, y: 3000 } },
      size: { thicknessMm: 200 },
      baseSurface: { to: "floor", elementId: "slab-1" },
    });
    // Wall B: crosses opening [1500, 3000] AND overhangs edge [6000, 7500] at y=1000
    m.ok({
      type: "create_element", kind: "wall", levelId: "L1", elementId: "wall-overhang",
      placement: { kind: "line", start: { x: 0, y: 1000 }, end: { x: 7500, y: 1000 } },
      size: { thicknessMm: 200 },
      baseSurface: { to: "floor", elementId: "slab-1" },
    });

    const revBefore = m.head.revision;

    // Single target + batch in metric
    const metricOut = await run(m, ctx => {
      const single = checks.wallSlabContact(ctx, {
        wall: "wall-supported",
        slab: "slab-1",
      });
      const batch = checks.wallSlabContact(ctx, {
        tolerance: mm(10),
        requirements: [
          { wall: "wall-supported", slab: "slab-1", span: "full" },
          { wall: "wall-overhang", slab: "slab-1", span: "full", intent: "contact_required" },
          { wall: "wall-overhang", slab: "slab-1", span: { from: mm(0), to: mm(1500) }, intent: "contact_required" },
          { wall: "wall-overhang", slab: "slab-1", span: "full", intent: "elevation_only" },
          { wall: "missing-wall", slab: "slab-1" },
        ],
      });
      ctx.report("single", single);
      ctx.report("batch", batch);
    });

    // Strictly read-only
    expect(metricOut.kind === "edits" ? metricOut.batches : []).toEqual([]);
    expect(m.head.revision).toBe(revBefore);

    const single = metricOut.report?.[0]?.value as WallSlabContactReport;
    expect(single.unitSystem).toBe("metric");
    expect(single.summary).toEqual({
      total: 1, clear: 1, gap: 0, not_required: 0, not_verified: 0, complete: true, allClear: true,
    });
    expect(single.items[0]).toMatchObject({
      wallId: "wall-supported",
      slabId: "slab-1",
      status: "clear",
      coverageRatio: 1,
      requiredLengthMm: 5000,
      supportedLengthMm: 5000,
      unsupportedLengthMm: 0,
    });
    expect(single.items[0]!.message).toContain(lengthText(5000, "metric"));

    const batch = metricOut.report?.[1]?.value as WallSlabContactReport;
    expect(batch.summary).toEqual({
      total: 5, clear: 2, gap: 1, not_required: 1, not_verified: 1, complete: false, allClear: false,
    });
    expect(batch.items[1]).toMatchObject({
      wallId: "wall-overhang",
      status: "gap",
      intent: "contact_required",
      requiredLengthMm: 7500,
      supportedLengthMm: 4500,
      unsupportedLengthMm: 3000,
    });
    expect(batch.items[1]!.unsupportedSpans.map(s => [s.kind, s.startMm, s.endMm])).toEqual([
      ["over_opening", 1500, 3000],
      ["beyond_edge", 6000, 7500],
    ]);
    expect(batch.items[1]!.witnesses[0]!.message).toContain(lengthText(1500, "metric"));
    expect(batch.items[2]).toMatchObject({ status: "clear", coverageRatio: 1, requiredLengthMm: 1500 });
    expect(batch.items[3]).toMatchObject({
      status: "not_required",
      intent: "elevation_only",
      bindingKind: "named_elevation_binding",
      unsupportedLengthMm: 3000,
    });
    expect(batch.items[4]).toMatchObject({ status: "not_verified", coverageRatio: null });

    // Switch model to imperial and verify display units format in ft/in
    m.ok({ type: "set_model_unit_system", expected: "metric", unitSystem: "imperial" });
    const imperialOut = await run(m, ctx => {
      ctx.report("imperial", checks.wallSlabContact(ctx, {
        wall: "wall-overhang",
        slab: "slab-1",
        span: { from: ft(0), to: ft(24) },
        tolerance: inch(0.5),
      }));
    });
    const imp = imperialOut.report?.[0]?.value as WallSlabContactReport;
    expect(imp.unitSystem).toBe("imperial");
    expect(imp.items[0]!.status).toBe("gap");
    expect(imp.items[0]!.message).toContain("'");
    expect(imp.items[0]!.unsupportedSpans[0]!.summary).toContain("'");
  });

  it("refuses unknown options, bad enums, conflicting modes, and invalid spans upfront", async () => {
    const m = twoLevels();
    const call = async (spec: unknown) => {
      const out = await run(m, ctx => {
        checks.wallSlabContact(ctx, spec as never);
      });
      return out;
    };

    await expect(call({ wall: "w", slab: "s", unknowOption: 1 })).rejects.toThrow(/unknowOption/);
    await expect(call({ requirements: [{ wall: "w", slab: "s", badKey: true }] })).rejects.toThrow(/badKey/);
    await expect(call({ wall: "w", slab: "s", span: { from: mm(0), to: mm(1000), extra: 1 } })).rejects.toThrow(/extra/);
    await expect(call({ wall: "w", slab: "s", requirements: [{ wall: "w", slab: "s" }] })).rejects.toThrow(/not both/);
    await expect(call({ requirements: [] })).rejects.toThrow(/non-empty/);
    await expect(call({ wall: "w", slab: "s", end: "side" })).rejects.toThrow(/"base" or "top"/);
    await expect(call({ wall: "w", slab: "s", face: "middle" })).rejects.toThrow(/"top" or "underside"/);
    await expect(call({ wall: "w", slab: "s", intent: "maybe" })).rejects.toThrow(/"contact_required" or "elevation_only"/);
    await expect(call({ wall: "w", slab: "s", span: { from: mm(2000), to: mm(1000) } })).rejects.toThrow(/0 <= from < to/);
    await expect(call({ wall: "w", slab: "s", tolerance: mm(-5) })).rejects.toThrow(/zero or positive/);
  });

  it("fails closed when a registered slab cutter kind is absent from a partial read", async () => {
    const m = twoLevels();
    let slabId = "";
    let wallId = "";
    await run(m, ctx => {
      slabId = building.floor(ctx, {
        level: "L1", thickness: mm(200),
        points: [{ x: mm(0), y: mm(0) }, { x: mm(6000), y: mm(0) }, { x: mm(6000), y: mm(4000) }, { x: mm(0), y: mm(4000) }],
      });
      wallId = building.wall(ctx, {
        level: "L1", from: { x: mm(500), y: mm(2000) }, to: { x: mm(5500), y: mm(2000) },
        thickness: mm(200), height: mm(3000), base: "slab below",
      });
    }, { all: true });

    const cutPack = definePack({ id: "cutcheck", name: "CutCheck", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
      contribute(HOST_VOID_POINT, [{ kind: "cutcheck.void", label: "Void", hostKinds: ["slab"], voidOf: () => null }]),
    ]);
    const cutSet = PackSet.create([ARCHITECTURE_PACK, cutPack]);

    const cutter = { id: "c1", kind: "cutcheck.void", version: 1, authoredRev: {}, hostId: slabId } as unknown as BimElement;
    const withCutter = new Log({ ...m.head, elements: { ...m.head.elements, c1: cutter } });

    // Partial read omitting cutcheck.void (so c1 is NOT in the slice) -> fail-closed not_verified
    const partial = await run(withCutter, ctx => {
      ctx.report("res", checks.wallSlabContact(ctx, { wall: wallId, slab: slabId }));
    }, { levels: true, kinds: ["wall", "slab"] }, cutSet);
    const partialReport = partial.report?.[0]?.value as WallSlabContactReport;
    expect(partialReport.items[0]).toMatchObject({
      status: "not_verified",
      reason: expect.stringMatching(/cutter/i),
    });

    // Complete read with no cutter hosted on slabId -> clear
    const complete = await run(m, ctx => {
      ctx.report("res", checks.wallSlabContact(ctx, { wall: wallId, slab: slabId }));
    }, { all: true }, cutSet);
    const completeReport = complete.report?.[0]?.value as WallSlabContactReport;
    expect(completeReport.items[0]).toMatchObject({ status: "clear", coverageRatio: 1 });

    // Complete read WITH a cutter hosted on slabId -> not_verified
    const cutOut = await run(withCutter, ctx => {
      ctx.report("res", checks.wallSlabContact(ctx, { wall: wallId, slab: slabId }));
    }, { all: true }, cutSet);
    expect((cutOut.report?.[0]?.value as WallSlabContactReport).items[0]).toMatchObject({
      status: "not_verified",
      reason: expect.stringMatching(/cutter/i),
    });
  });

  it("is discoverable in bim_script_reference without regressing existing queries", () => {
    const contactHits = searchReference("wall slab contact span overhang gap", 5).map(h => `${h.kind}:${h.name}`);
    expect(contactHits.slice(0, 3)).toContain("function:checks.wallSlabContact");

    const pdfHits = searchReference("which PDF pages are linked", 5).map(h => `${h.kind}:${h.name}`);
    expect(pdfHits.slice(0, 3)).toContain("function:documents.underlays");
  });
});
