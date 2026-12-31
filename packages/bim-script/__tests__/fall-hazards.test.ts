// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit tests for Issue #2280 remaining steps:
 * - `checks.fallHazards` with `byStage: true` and `atStage` (stage id or name)
 * - `architecture.fall_hazard` lint rule via `checks.configureRules` and `checks.constructability`
 * - `documents.fallHazardSheet` per-level tagged fall-hazard plan sheets
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { gatedRecordFeatures, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import {
  building, checks, defineScript, documents, runScript, schedule, sliceModel, units,
  type ConstructabilityReview, type FallHazardReport, type FallHazardSheetsResult, type ScriptContext,
} from "../src";

installFirstPartyAddOns();
const { ft } = units;
const inch = units.in;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

function baseModel(): ModelState {
  const m = twoLevels("kit-fall-hazards");
  m.ok({ type: "update_level", levelId: "L2", elevationMm: 12 * 304.8 });
  m.ok({ type: "create_element", kind: "slab", levelId: "L1", elementId: "ground-pad", size: { thicknessMm: 150 }, placement: { kind: "area", outline: [{ x: -3000, y: -3000 }, { x: 12000, y: -3000 }, { x: 12000, y: 9000 }, { x: -3000, y: 9000 }] } });
  return m.head;
}

const ALL_FEATURES: readonly string[] = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

async function run(body: (ctx: ScriptContext) => void, reads: Record<string, unknown> = { all: true }) {
  const script = defineScript({ kind: "layout", reads: reads as never, parameters: {}, run: body });
  const slice = sliceModel(baseModel(), script.manifest.reads, [], ALL_FEATURES);
  return runScript(script, { slice, values: {}, scriptHash: "sha256:fall-hazards-kit" });
}

function buildStagedDeck(ctx: ScriptContext): string {
  const floor = building.floor(ctx, { level: "L2", points: rect(0, 0, 20, 12), holes: [rect(14, 4, 17, 7)], thickness: inch(8), mark: "L2-DECK" });
  const rail = building.railing(ctx, { level: "L2", from: at(0, 0.25), to: at(20, 0.25), height: inch(42), style: "glass" });
  const parapet = building.wall(ctx, { level: "L2", from: at(20, 0), to: at(20, 12), thickness: inch(8), height: inch(36) });
  const wall = building.wall(ctx, { level: "L2", from: at(0, 0), to: at(0, 12), thickness: inch(8), height: ft(10) });
  schedule.addStage(ctx, { id: "stage-frame", name: "Frame", order: 1, elementIds: [floor, parapet, wall] });
  schedule.addStage(ctx, { id: "stage-guards", name: "Guards", order: 2, elementIds: [rail] });
  return floor;
}

describe("checks.fallHazards 4D stage evaluation (byStage and atStage)", () => {
  it("reports per-stage exposure in chronological order and supports atStage by id or name", async () => {
    let timeline: FallHazardReport | undefined;
    let atFrameByName: FallHazardReport | undefined;
    let atGuardsById: FallHazardReport | undefined;
    await run((ctx) => {
      const floor = buildStagedDeck(ctx);
      timeline = checks.fallHazards(ctx, { guardHeight: inch(42), minDrop: inch(30), ids: [floor], byStage: true });
      atFrameByName = checks.fallHazards(ctx, { guardHeight: inch(42), minDrop: inch(30), ids: [floor], atStage: "Frame" });
      atGuardsById = checks.fallHazards(ctx, { guardHeight: inch(42), minDrop: inch(30), ids: [floor], atStage: "stage-guards" });
    });
    expect(timeline!.stages).toHaveLength(2);
    expect(timeline!.stages![0]!.stage.name).toBe("Frame");
    expect(timeline!.stages![0]!.summary.runs).toBe(3);
    expect(timeline!.stages![0]!.summary.constructionOnlyRuns).toBe(1);
    expect(timeline!.stages![1]!.stage.name).toBe("Guards");
    expect(timeline!.stages![1]!.summary.runs).toBe(2);
    expect(timeline!.stages![1]!.summary.constructionOnlyRuns).toBe(0);

    expect(atFrameByName!.basis.atStage?.id).toBe("stage-frame");
    expect(atFrameByName!.summary.runs).toBe(3);
    expect(atGuardsById!.basis.atStage?.id).toBe("stage-guards");
    expect(atGuardsById!.summary.runs).toBe(2);
  });

  it("refuses unknown stages and conflicting stage options", async () => {
    await expect(run((ctx) => {
      buildStagedDeck(ctx);
      checks.fallHazards(ctx, { guardHeight: inch(42), minDrop: inch(30), atStage: "No Such Stage" });
    })).rejects.toThrow(/no construction stage is called "No Such Stage"/);

    await expect(run((ctx) => {
      buildStagedDeck(ctx);
      checks.fallHazards(ctx, { guardHeight: inch(42), minDrop: inch(30), byStage: true, atStage: "Frame" });
    })).rejects.toThrow(/either byStage or atStage/);

    await expect(run((ctx) => {
      buildStagedDeck(ctx);
      checks.fallHazards(ctx, { guardHeight: inch(42), minDrop: inch(30), stages: false, byStage: true });
    })).rejects.toThrow(/stages: false/);
  });
});

describe("architecture.fall_hazard in checks.constructability", () => {
  it("runs under 'fall hazard' once project heights are configured with checks.configureRules", async () => {
    let before: ConstructabilityReview | undefined;
    let after: ConstructabilityReview | undefined;
    await run((ctx) => {
      buildStagedDeck(ctx);
      before = checks.constructability(ctx, { levels: ["Level 2"], categories: ["fall hazard"] });
      checks.configureRules(ctx, {
        layer: "project",
        rules: { "architecture.fall_hazard": { params: { guard_height_in: 42, min_drop_in: 30 } } },
      });
      after = checks.constructability(ctx, { levels: ["Level 2"], categories: ["fall hazard"] });
    });
    expect(before!.total).toBe(0);
    expect(before!.rules.find((r) => r.rule === "architecture.fall_hazard")).toMatchObject({ state: "not run", why: expect.stringContaining("guard_height_in") });
    expect(after!.byCategory["fall hazard"]).toBe(3);
    expect(after!.rules.find((r) => r.rule === "architecture.fall_hazard")).toMatchObject({ state: "ran", findings: 3 });
  });
});

describe("documents.fallHazardSheet", () => {
  it("creates one tagged fall-hazard plan sheet for a single level and one per level when level is omitted", async () => {
    let single: FallHazardSheetsResult | undefined;
    let multi: FallHazardSheetsResult | undefined;
    const out = await run((ctx) => {
      buildStagedDeck(ctx);
      single = documents.fallHazardSheet(ctx, {
        number: "FH-2",
        level: "Level 2",
        guardHeight: inch(42),
        minDrop: inch(30),
      });
      multi = documents.fallHazardSheet(ctx, {
        number: "FH-ALL",
        guardHeight: inch(42),
        minDrop: inch(30),
      });
    });
    expect(out.kind).toBe("edits");
    expect(single!.sheets).toHaveLength(1);
    expect(single!.sheets[0]).toMatchObject({ number: "FH-2", levelName: "Level 2" });
    expect(single!.sheets[0]!.report.edges.length).toBeGreaterThanOrEqual(2);
    expect(single!.sheets[0]!.report.stages?.length).toBe(2);

    // Multi-level: creates one sheet for Level 1 (ground-pad) and one for Level 2 (L2-DECK).
    expect(multi!.sheets.map((s) => [s.number, s.levelName])).toEqual([
      ["FH-ALL-1", "Level 1"],
      ["FH-ALL-2", "Level 2"],
    ]);
  });

  it("refuses partial reads, missing guardHeight/minDrop, unknown options and conflicting level/levels", async () => {
    await expect(run((ctx) => {
      documents.fallHazardSheet(ctx, { number: "FH-1", guardHeight: inch(42), minDrop: inch(30) });
    }, { levels: true })).rejects.toThrow(/reads: \{ all: true \}/);

    await expect(run((ctx) => {
      documents.fallHazardSheet(ctx, { number: "FH-1", guardHeight: inch(0), minDrop: inch(30) });
    })).rejects.toThrow(/guardHeight/);

    await expect(run((ctx) => {
      documents.fallHazardSheet(ctx, { number: "FH-1", level: "Level 2", levels: ["Level 2"], guardHeight: inch(42), minDrop: inch(30) });
    })).rejects.toThrow(/either level or levels/);

    await expect(run((ctx) => {
      documents.fallHazardSheet(ctx, { number: "FH-1", guardHeight: inch(42), minDrop: inch(30), bogus: true } as never);
    })).rejects.toThrow(/bogus/);
  });
});
