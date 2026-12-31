/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Issue #2260 Later Step 4:
 * End-to-end `documents.readPlanSet` script kit tests:
 * - Multi-level read across 3 levels (PDF + DXF + DWG) with shared/per-level controls,
 *   exact per-level grid residuals, and vertical alignment without auto-placing anything.
 * - Misaligned upper-level sheet surfaces in `exceededLevelIds` and `verticalAlignment`.
 * - Fail-closed refusals (empty plans, duplicates, wrong-level host, misspelled options).
 * - Reference discovery for `documents.readPlanSet` without disturbing `documents.underlays`.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, searchReference, sliceModel, type PlanSetRead } from "../src";

const PIN = `sha256:${"8".repeat(64)}`;

function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

type Seg = { x1: number; y1: number; x2: number; y2: number; layer: string };

function arcSegments(cx: number, cy: number, r: number, a0Deg: number, a1Deg: number, layer: string, steps = 8): Seg[] {
  const out: Seg[] = [];
  for (let i = 0; i < steps; i++) {
    const t0 = ((a0Deg + ((a1Deg - a0Deg) * i) / steps) * Math.PI) / 180;
    const t1 = ((a0Deg + ((a1Deg - a0Deg) * (i + 1)) / steps) * Math.PI) / 180;
    out.push({
      x1: cx + r * Math.cos(t0), y1: cy + r * Math.sin(t0),
      x2: cx + r * Math.cos(t1), y2: cy + r * Math.sin(t1),
      layer,
    });
  }
  return out;
}

function roomSegments(k: number, shiftXMm: number, wallLayer: string, doorLayer: string, winLayer: string): Seg[] {
  const s = (x1: number, y1: number, x2: number, y2: number, layer: string): Seg => ({
    x1: (x1 + shiftXMm) / k, y1: y1 / k, x2: (x2 + shiftXMm) / k, y2: y2 / k, layer,
  });
  return [
    s(-100, -100, 1000, -100, wallLayer), s(1900, -100, 6100, -100, wallLayer),
    s(100, 100, 1000, 100, wallLayer), s(1900, 100, 5900, 100, wallLayer),
    s(1000, -100, 1000, 100, wallLayer), s(1900, -100, 1900, 100, wallLayer),
    ...arcSegments((1000 + shiftXMm) / k, 100 / k, 900 / k, 0, 90, doorLayer),
    s(1000, 100, 1000, 1000, doorLayer),
    s(-100, 4100, 2200, 4100, wallLayer), s(3800, 4100, 6100, 4100, wallLayer),
    s(100, 3900, 2200, 3900, wallLayer), s(3800, 3900, 5900, 3900, wallLayer),
    s(2200, 3900, 2200, 4100, winLayer), s(3800, 3900, 3800, 4100, winLayer),
    s(2200, 3985, 3800, 3985, winLayer), s(2200, 4015, 3800, 4015, winLayer),
    s(6100, -100, 6100, 4100, wallLayer), s(5900, 100, 5900, 3900, wallLayer),
    s(-100, -100, -100, 4100, wallLayer), s(100, 100, 100, 3900, wallLayer),
  ];
}

async function modelWithThreeUnderlays(l2ShiftXMm = 0): Promise<ModelState> {
  let base: ModelState = { modelId: "plan-set-script-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  base = apply(base, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  base = apply(base, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 });
  base = apply(base, { type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 7200 });

  const kPdf = (25.4 / 72) * 50;
  const setup = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["drawing_underlay"] },
    parameters: {},
    run(ctx) {
      documents.linkCad(ctx, {
        id: "u-l1", name: "A-101.pdf", format: "pdf", paperScale: "1:50", host: { kind: "level", level: "L1" },
        vectors: {
          layers: [{ name: "PDF" }],
          segments: roomSegments(kPdf, 0, "PDF", "PDF", "PDF"),
          texts: [{ x: 3000 / kPdf, y: 2000 / kPdf, text: "OFFICE 101", height: 150 / kPdf, layer: "PDF" }],
        },
      });
      documents.linkCad(ctx, {
        id: "u-l2", name: "A-102.dxf", format: "dxf", cadUnit: "mm", host: { kind: "level", level: "L2" },
        vectors: {
          layers: [{ name: "A-WALL" }, { name: "A-DOOR" }, { name: "A-GLAZ" }],
          segments: roomSegments(1, l2ShiftXMm, "A-WALL", "A-DOOR", "A-GLAZ"),
          texts: [{ x: 3000 + l2ShiftXMm, y: 2000, text: "OFFICE 201", height: 150, layer: "A-WALL" }],
        },
      });
      documents.linkCad(ctx, {
        id: "u-l3", name: "A-103.dwg", format: "dwg", cadUnit: "mm", host: { kind: "level", level: "L3" },
        vectors: {
          layers: [{ name: "A-WALL" }, { name: "A-DOOR" }, { name: "A-GLAZ" }],
          segments: roomSegments(1, 0, "A-WALL", "A-DOOR", "A-GLAZ"),
          texts: [{ x: 3000, y: 2000, text: "OFFICE 301", height: 150, layer: "A-WALL" }],
        },
      });
    },
  });
  const out = await runScript(setup, { slice: sliceModel(base, setup.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
  if (out.kind !== "edits") throw new Error("setup failed");
  return out.batches.reduce(apply, base);
}

describe("documents.readPlanSet script kit (#2260)", () => {
  beforeAll(() => installFirstPartyAddOns());

  const kPdf = (25.4 / 72) * 50;
  const grid = (k: number, p3MissMm = 0) => [
    { sheet: { x: 0, y: 0 }, modelMm: { x: 0, y: 0 } },
    { sheet: { x: 6000 / k, y: 0 }, modelMm: { x: 6000, y: 0 } },
    { sheet: { x: 0, y: 4000 / k }, modelMm: { x: p3MissMm, y: 4000 } },
  ];

  it("reads 3 linked levels in one read-only call with zero staged edits", async () => {
    const model = await modelWithThreeUnderlays(0);
    const inspect = defineScript({
      kind: "inspect",
      reads: { levels: true, kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        const set = documents.readPlanSet(ctx, {
          plans: [
            { level: "L1", underlayId: "u-l1", crop: { minX: -200 / kPdf, minY: -200 / kPdf, maxX: 6200 / kPdf, maxY: 4200 / kPdf }, controls: grid(kPdf) },
            { level: "L2", underlayId: "u-l2", layers: ["A-WALL"] },
            { level: "L3", underlayId: "u-l3", layers: ["A-WALL"] },
          ],
          crop: { minX: -200, minY: -200, maxX: 6200, maxY: 4200 },
          controls: grid(1),
          maxResidualMm: 2,
          stackToleranceMm: 150,
        });
        ctx.report("set", set);
      },
    });
    const out = await runScript(inspect, { slice: sliceModel(model, inspect.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.batches).toEqual([]);
    const set = out.report?.[0]?.value as PlanSetRead;
    expect(set.summary).toMatchObject({
      levelCount: 3,
      readyLevelCount: 3,
      exceededLevelIds: [],
      worstResidualMm: 0,
      totalWalls: 12,
      totalDoors: 3,
      totalWindows: 3,
      totalRooms: 3,
    });
    expect(set.verticalAlignment.totalStacked).toBe(8);
    expect(set.verticalAlignment.totalOffset).toBe(0);
  });

  it("flags a misaligned upper-level sheet with residual and vertical wall offset", async () => {
    const model = await modelWithThreeUnderlays(350);
    const inspect = defineScript({
      kind: "inspect",
      reads: { levels: true, kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        const set = documents.readPlanSet(ctx, {
          plans: [
            { level: "L1", underlayId: "u-l1", crop: { minX: -200 / kPdf, minY: -200 / kPdf, maxX: 6200 / kPdf, maxY: 4200 / kPdf }, controls: grid(kPdf) },
            { level: "L2", underlayId: "u-l2", controls: grid(1, 24), layers: ["A-WALL"] },
            { level: "L3", underlayId: "u-l3", layers: ["A-WALL"] },
          ],
          crop: { minX: -200, minY: -200, maxX: 6800, maxY: 4200 },
          controls: grid(1),
          maxResidualMm: 2,
          stackToleranceMm: 150,
        });
        ctx.report("set", set);
      },
    });
    const out = await runScript(inspect, { slice: sliceModel(model, inspect.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    if (out.kind !== "edits") throw new Error(`unexpected ${out.kind}`);
    expect(out.batches).toEqual([]);
    const set = out.report?.[0]?.value as PlanSetRead;
    expect(set.summary.exceededLevelIds).toEqual(["L2"]);
    expect(set.summary.worstLevelId).toBe("L2");
    expect(set.summary.worstResidualMm).toBe(24);
    expect(set.levels[1]!.gridResidual.withinLimit).toBe(false);
    expect(set.verticalAlignment.pairs[0]!.maxOffsetMm).toBe(350);
    expect(set.verticalAlignment.pairs[0]!.offsetCount).toBe(2);
  });

  it("refuses misspelled options on top-level spec, crop, controls, and plan entries before reading the model", async () => {
    const model = await modelWithThreeUnderlays(0);
    const valid = {
      plans: [{ level: "L2", underlayId: "u-l2" }],
      crop: { minX: -200, minY: -200, maxX: 6200, maxY: 4200 },
      controls: grid(1),
      maxResidualMm: 2,
    };
    const tryBad = async (spec: object) => {
      const script = defineScript({
        kind: "inspect",
        reads: { levels: true, kinds: ["drawing_underlay"] },
        parameters: {},
        run(ctx) {
          documents.readPlanSet(ctx, spec as never);
        },
      });
      return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    };

    await expect(tryBad({ ...valid, maxResidalMm: 2 })).rejects.toThrow(/maxResidalMm.*maxResidualMm/);
    await expect(tryBad({ ...valid, crop: { ...valid.crop, minZ: 0 } })).rejects.toThrow(/minZ/);
    await expect(tryBad({ ...valid, controls: [{ ...valid.controls[0], shet: { x: 0, y: 0 } }] })).rejects.toThrow(/shet.*sheet/);
    await expect(tryBad({ ...valid, plans: [{ level: "L2", underlyId: "u-l2" }] })).rejects.toThrow(/underlyId.*underlayId/);
    await expect(tryBad({ ...valid, plans: [{ level: "L2", underlayId: "u-l2", crop: { ...valid.crop, maxZ: 1 } }] })).rejects.toThrow(/maxZ/);
  });

  it("refuses wrong-level underlay host in script execution", async () => {
    const model = await modelWithThreeUnderlays(0);
    const script = defineScript({
      kind: "inspect",
      reads: { levels: true, kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        documents.readPlanSet(ctx, {
          plans: [{ level: "L2", underlayId: "u-l1" }],
          crop: { minX: -200, minY: -200, maxX: 6200, maxY: 4200 },
          controls: grid(1),
        });
      },
    });
    await expect(runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN }))
      .rejects.toThrow(/hosted on level "Level 1 \(L1\)", not "Level 2" \(L2\)/i);
  });

  it("is discoverable via searchReference without perturbing documents.underlays ranking", () => {
    expect(searchReference("multi-level plan set", 3).map((h) => h.name)).toContain("documents.readPlanSet");
    expect(searchReference("residual per level", 3).map((h) => h.name)).toContain("documents.readPlanSet");
    expect(searchReference("one plan per level", 3).map((h) => h.name)).toContain("documents.readPlanSet");
    expect(searchReference("which PDF pages are linked", 3).map((h) => h.name)).toContain("documents.underlays");
  });
});
