/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, OPENING_SILL_KEY, planUnderlayOpening, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { building, defineScript, documents, runScript, searchReference, sliceModel, units } from "../src";
import type { OpeningFromCadSpec } from "../src/underlay-opening";
import openingFromCadExample from "../examples/opening-from-cad";

const PIN = `sha256:${"9".repeat(64)}`;
const LEVEL = "L2";

function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function base(): ModelState {
  return apply({ modelId: "cad-opening-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_level", levelId: LEVEL, name: "Level 2", elevationMm: 3600 });
}

type Line = { x1: number; y1: number; x2: number; y2: number; layer: string };
interface Case {
  readonly configure?: (spec: OpeningFromCadSpec) => OpeningFromCadSpec;
  readonly unit?: "mm" | "in";
  readonly rotationDeg?: number;
  readonly wallFrom?: { x: number; y: number };
  readonly wallTo?: { x: number; y: number };
  readonly segments: readonly Line[];
  readonly ask: Omit<OpeningFromCadSpec, "underlay" | "wall" | "height" | "sill"> & { height?: number; sill?: number };
}

async function run(c: Case) {
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: ["wall", "opening", "drawing_underlay"] }, parameters: {},
    run(ctx) {
      const unit = c.unit ?? "mm";
      const drawing = documents.linkCad(ctx, {
        id: "arch-plan", name: "A-201.dxf", format: "dxf", host: { kind: "level", level: LEVEL }, cadUnit: unit,
        modelAt: { x: units.mm(10_000), y: units.mm(20_000) }, ...(c.rotationDeg !== undefined ? { rotationDeg: c.rotationDeg } : {}),
        vectors: { unit, layers: [{ name: "A-WALL" }, { name: "A-OPENING" }], segments: c.segments },
      });
      const from = c.wallFrom ?? { x: 10_000, y: 20_000 }, to = c.wallTo ?? { x: 16_000, y: 20_000 };
      const wall = building.wall(ctx, { level: LEVEL, from: { x: units.mm(from.x), y: units.mm(from.y) }, to: { x: units.mm(to.x), y: units.mm(to.y) },
        height: units.mm(3000), thickness: units.mm(200) });
      const { height = 1100, sill = 300, ...rest } = c.ask;
      const spec = { underlay: drawing, wall, height: units.mm(height), sill: units.mm(sill), ...rest };
      ctx.report("result", documents.openingFromCad(ctx, c.configure ? c.configure(spec) : spec));
    },
  });
  const initial = base();
  const out = await runScript(script, { slice: sliceModel(initial, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
  if (out.kind !== "edits") throw new Error("expected an edit preview");
  const result = out.report?.[0]?.value as { status: string; reason?: string; openingId?: string; wall?: string; along?: unknown; width?: unknown };
  return { result, model: out.batches.reduce(apply, initial) };
}

const wallFaces: Line[] = [{ x1: 0, y1: -100, x2: 6000, y2: -100, layer: "A-WALL" }, { x1: 0, y1: 100, x2: 6000, y2: 100, layer: "A-WALL" }];
const openingLine: Line = { x1: 2400, y1: 0, x2: 3500, y2: 0, layer: "A-OPENING" };
const ask = { line: { from: { x: 3500, y: 0 }, to: { x: 2400, y: 0 } }, openingLayers: ["a-opening"], id: "op-1" };

describe("documents.openingFromCad", () => {
  it("stages one unfilled opening centred on the line, with the line's width and the given height and sill", async () => {
    const { result, model } = await run({ segments: [...wallFaces, openingLine], ask });
    expect(result).toMatchObject({ status: "staged", openingId: "op-1", layer: "A-OPENING" });
    const opening = model.elements["op-1"];
    if (opening?.kind !== "opening") throw new Error("expected a native opening");
    expect(model.elements[opening.hostId]?.kind).toBe("wall");
    expect(opening).toMatchObject({ openingType: "opening", hostId: result.wall, offset: 2950, width: 1100, height: 1100 });
    expect(opening.values).toMatchObject({ [OPENING_SILL_KEY]: 300, "opening.cad_underlay": "arch-plan",
      "opening.cad_layer": "A-OPENING", "opening.cad_line": "2400,0 3500,0" });
  });

  it("honours the drawing's units and its rotation on the level", async () => {
    // Inches, turned 90 degrees: the drawing's x axis runs up the model's y axis.
    const inch = (n: number) => n / 25.4;
    const { result, model } = await run({ unit: "in", rotationDeg: 90, wallFrom: { x: 10_000, y: 20_000 }, wallTo: { x: 10_000, y: 26_000 },
      segments: [{ x1: inch(2400), y1: 0, x2: inch(3500), y2: 0, layer: "A-OPENING" }],
      ask: { ...ask, line: { from: { x: inch(2400), y: 0 }, to: { x: inch(3500), y: 0 } } } });
    expect(result.status).toBe("staged");
    const opening = model.elements["op-1"];
    if (opening?.kind !== "opening") throw new Error("expected a native opening");
    expect(opening.offset).toBeCloseTo(2950, 3);
    expect(opening.width).toBeCloseTo(1100, 3);
  });

  it("refuses a line off the wall, on another layer, part of an arc, or not in the drawing, and places nothing", async () => {
    const off = await run({ wallFrom: { x: 10_000, y: 20_040 }, wallTo: { x: 16_000, y: 20_040 }, segments: [openingLine], ask });
    expect(off.result).toEqual({ status: "not_placed", reason: expect.stringContaining("40 mm off the line of wall") });
    expect(off.model.elements["op-1"]).toBeUndefined();

    const face = await run({ segments: [...wallFaces, openingLine], ask: { ...ask, line: { from: { x: 0, y: 100 }, to: { x: 6000, y: 100 } } } });
    expect(face.result).toEqual({ status: "not_placed", reason: expect.stringContaining("layer A-WALL, which is not one of the named opening layers") });

    const chained = await run({ segments: [openingLine, { x1: 3500, y1: 0, x2: 3700, y2: 150, layer: "A-OPENING" }], ask });
    expect(chained.result).toEqual({ status: "not_placed", reason: expect.stringContaining("arc or polyline") });

    const missing = await run({ segments: [openingLine], ask: { ...ask, line: { from: { x: 2400, y: 0 }, to: { x: 3400, y: 0 } } } });
    expect(missing.result).toEqual({ status: "not_placed", reason: expect.stringContaining("no stored line with those two ends") });

    const tall = await run({ segments: [openingLine], ask: { ...ask, height: 2800 } });
    expect(tall.result).toEqual({ status: "not_placed", reason: expect.stringContaining("would be above wall") });
    for (const r of [face, chained, missing, tall]) expect(r.model.elements["op-1"]).toBeUndefined();
  });

  it("does not trim an overhanging line to the wall or cut a line across the wall", async () => {
    for (const [x1, y1, x2, y2, why] of [[-2, 0, 1100, 0, "past the end"], [4800, 0, 6002, 0, "past the end"], [2600, -2, 2600, 2, "across the wall"]] as const) {
      const line = { from: { x: x1, y: y1 }, to: { x: x2, y: y2 } };
      const { result, model } = await run({ segments: [{ x1, y1, x2, y2, layer: "A-OPENING" }], ask: { ...ask, line } });
      expect(result).toMatchObject({ status: "not_placed", reason: expect.stringContaining(why) });
      expect(model.elements["op-1"]).toBeUndefined();
    }
  });

  it("keeps a fractional jamb and the other at the exact wall end", async () => {
    const x1 = 4200.0006;
    const line = { from: { x: x1, y: 0 }, to: { x: 6000, y: 0 } };
    const { model } = await run({ segments: [{ ...openingLine, x1, x2: 6000 }], ask: { ...ask, line } });
    const opening = model.elements["op-1"];
    if (opening?.kind !== "opening") throw new Error("expected an opening at the end");
    expect(opening.offset - opening.width / 2).toBeCloseTo(x1, 6);
    expect(opening.offset + opening.width / 2).toBeCloseTo(6000, 6);
  });

  it("checks the full wall profile and requires a straight host and live drawing", async () => {
    const { model, result } = await run({ segments: [openingLine], ask });
    const wall = model.elements[result.wall ?? ""], drawing = model.elements["arch-plan"];
    if (wall?.kind !== "wall" || drawing?.kind !== "drawing_underlay") throw new Error("expected a wall and drawing");
    const bodyProfile = [0, 3100, 3100, 6000].map((atMm, i) => ({ atMm, baseMm: 0, topMm: i < 2 ? 3000 : 1250 }));
    const stepped = { ...model, elements: { ...model.elements, [wall.id]: { ...wall, bodyProfile } } };
    const spec = { underlayId: drawing.id, wallId: wall.id, line: ask.line, openingLayers: ask.openingLayers, heightMm: 1100, sillMm: 300 };
    expect(planUnderlayOpening(stepped, spec, "op-2")).toMatchObject({ ok: false, reason: expect.stringContaining("profile") });
    const level = model.elements[LEVEL];
    if (level?.kind !== "level") throw new Error("expected the host level");
    const placement = { kind: "path", levelId: level.id, start: wall.start, segments: [{ kind: "arc", to: wall.end, bulge: 0.25 }], offsetMm: 0, lateral: "center" } as const;
    const curved = { ...model, elements: { ...model.elements, [wall.id]: { ...wall, placement } } };
    expect(planUnderlayOpening(curved, spec, "op-2")).toMatchObject({ ok: false, reason: expect.stringContaining("straight wall") });
    const removed = { ...model, elements: { ...model.elements, [drawing.id]: { ...drawing, deleted: true } } };
    expect(() => planUnderlayOpening(removed, spec, "op-2")).toThrow(/not a linked drawing/);
  });

  it("projects exactly the coordinates matched against the stored line", async () => {
    let reads = 0;
    const line = { from: { get x() { return ++reads <= 2 ? 2400 : 2950; }, y: 0 }, to: { x: 3500, y: 0 } };
    const { model } = await run({ segments: [openingLine], ask: { ...ask, line } });
    expect(model.elements["op-1"]).toMatchObject({ offset: 2950, width: 1100 });
  });

  it("keeps the selected CAD line, endpoints and mark through validation and placement", async () => {
    let lines = 0, starts = 0, marks = 0;
    const other = { from: { x: 5000, y: 0 }, to: { x: 4000, y: 0 } };
    const { model } = await run({
      segments: [openingLine, { ...openingLine, x1: 4000, x2: 5000 }], ask,
      configure: (spec) => ({
        ...spec,
        get line() {
          return ++lines === 1 ? { get from() { return ++starts === 1 ? ask.line.from : other.from; }, to: ask.line.to } : other;
        },
        get mark() { return ++marks === 1 ? "OP-1" : "OP-2"; },
      }),
    });
    expect(model.elements["op-1"]).toMatchObject({ mark: "OP-1", offset: 2950, width: 1100 });
    expect([lines, starts, marks]).toEqual([1, 1, 1]);
  });

  it("keeps the requested CAD tolerance when deciding whether to place an opening", async () => {
    let reads = 0;
    const { result, model } = await run({
      wallFrom: { x: 10_000, y: 20_040 }, wallTo: { x: 16_000, y: 20_040 }, segments: [openingLine], ask,
      configure: (spec) => ({ ...spec, get tolerance() { return units.mm(++reads === 1 ? 5 : 50); } }),
    });
    expect(result).toMatchObject({ status: "not_placed", reason: expect.stringContaining("40 mm off") });
    expect(model.elements["op-1"]).toBeUndefined();
    expect(reads).toBe(1);
  });

  it.each(["height", "sill", "tolerance"] as const)("refuses a second unit label on CAD %s", async (key) => {
    const mislabeled = { ...units.mm(20), unit: "ft" };
    await expect(run({ segments: [openingLine], ask, configure: (spec) => ({ ...spec, [key]: mislabeled }) }))
      .rejects.toThrow(/extra unit field/);
  });

  it("rejects a misspelt tolerance or a misplaced endpoint option", async () => {
    const wrong = { ...ask, tolerence: units.mm(50) };
    await expect(run({ segments: [openingLine], ask: wrong })).rejects.toThrow(/tolerence/);
    const line = { ...ask.line, from: { ...ask.line.from, z: 30 } };
    await expect(run({ segments: [openingLine], ask: { ...ask, line } })).rejects.toThrow(/line.from.*z/);
  });

  it("refuses an empty opening layer list as misuse", async () => {
    await expect(run({ segments: [openingLine], ask: { ...ask, openingLayers: [" "] } })).rejects.toThrow(/Name at least one opening layer/);
  });

  it("runs the worked example: one opening staged, the wall face and arc refused", async () => {
    const initial = base();
    const out = await runScript(openingFromCadExample, { slice: sliceModel(initial, openingFromCadExample.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
    if (out.kind !== "edits") throw new Error("expected an edit preview");
    const model = out.batches.reduce(apply, initial);
    expect(model.elements["dxf-opening-example"]).toMatchObject({ kind: "opening", openingType: "opening", width: 1100, offset: 2950, mark: "OP-1" });
    const refused = out.report?.find((r) => r.label === "Refused, nothing placed")?.value as Record<string, { status: string }>;
    expect(refused.wallFace?.status).toBe("not_placed");
    expect(refused.arc?.status).toBe("not_placed");
  });

  it("a later drawing revision that moves the line flags the opening it placed", async () => {
    const { model: placed } = await run({ segments: [...wallFaces, openingLine], ask });
    const step = async (model: ModelState, body: Parameters<typeof defineScript>[0]["run"]) => {
      const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["wall", "opening", "drawing_underlay"] }, parameters: {}, run: body });
      const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
      if (out.kind !== "edits") throw new Error("expected an edit preview");
      return { model: out.batches.reduce(apply, model), report: out.report };
    };
    // Revision 2 moves the A-OPENING line 200 mm east; the wall faces are unchanged.
    const { model: revised } = await step(placed, (ctx) => {
      documents.linkCad(ctx, {
        id: "arch-plan-r2", name: "A-201-r2.dxf", format: "dxf", host: { kind: "level", level: LEVEL }, cadUnit: "mm",
        modelAt: { x: units.mm(10_000), y: units.mm(20_000) },
        vectors: { unit: "mm", layers: [{ name: "A-WALL" }, { name: "A-OPENING" }], segments: [...wallFaces, { ...openingLine, x1: 2600, x2: 3700 }] },
      });
    });
    const { report } = await step(revised, (ctx) => {
      ctx.report("impacts", documents.reviewUnderlayOpeningImpacts(ctx, "arch-plan", "arch-plan-r2", { openingIds: ["op-1"], grid: units.mm(1) }));
    });
    const impacts = report?.[0]?.value as { affected: readonly { openingId: string }[] };
    expect(impacts.affected.map((a) => a.openingId)).toEqual(["op-1"]);
  });

  it("is found when someone looks for an opening from a DXF line", () => {
    expect(searchReference("walls off the linked drawing", 3).map((hit) => hit.name)).toContain("drawing-offsets");
    expect(searchReference("place a wall opening from a dxf line", 5).map((hit) => hit.name)).toContain("documents.openingFromCad");
  });
});
