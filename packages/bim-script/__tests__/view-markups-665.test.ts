/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  SHEET_MARKUPS_FEATURE,
  VIEW_MARKUPS_FEATURE,
  buildViewScene,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { defineScript, markups, runScript, searchReference, sliceModel, units } from "../src/index";

const FEATURES = [SHEET_MARKUPS_FEATURE, VIEW_MARKUPS_FEATURE] as const;

function runCmd(model: ModelState, cmd: Command): ModelState {
  const r = withUpgradePolicy((f) => FEATURES.includes(f as (typeof FEATURES)[number]), () => executeCommand(model, cmd));
  if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
  return r.model;
}

function makeModel(): ModelState {
  let m: ModelState = { modelId: "script-view-markups-665", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = runCmd(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = runCmd(m, { type: "create_view", viewId: "view-plan", name: "Level 1 Floor Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 48 } });
  m = runCmd(m, { type: "create_view", viewId: "view-3d", name: "3D View", viewType: "three_d" });
  return m;
}

describe("bim-script model-view markups (#665)", () => {
  it("adds, lists, yellow-lines, renders, and clears markups directly on a model view", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["level", "view", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const id1 = markups.addOnView(ctx, "Level 1 Floor Plan", {
          id: "vm-1",
          points: [{ x: units.ft(4), y: units.ft(6) }, { x: units.ft(10), y: units.ft(6) }],
          color: "#dc2626",
          note: "Check branch duct clearance",
        });
        const id2 = markups.addOnView(ctx, "view-plan", {
          id: "vm-2",
          tool: "highlighter",
          color: "#facc15",
          widthMm: 9,
          points: [{ x: units.ft(2), y: units.ft(2) }, { x: units.ft(8), y: units.ft(2) }],
        });
        markups.setNote(ctx, id2, "Corridor clear width check");
        markups.markAddressed(ctx, id2, { note: "Confirmed 6 ft clear" });

        ctx.report("views", markups.viewsWithMarkups(ctx, { status: "all" }));
        ctx.report("list", markups.listView(ctx, "Level 1 Floor Plan"));
        markups.renderView(ctx, "view-plan", { focusMarkupIds: [id1] });
        markups.clearView(ctx, "view-plan", { status: "addressed" });
        ctx.report("afterClear", markups.listView(ctx, "view-plan").map((m) => [m.id, m.status]));
      },
    });

    const out = await runScript(script, { slice: sliceModel(makeModel(), script.manifest.reads, [], FEATURES), values: {}, scriptHash: "vm-665" });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    expect(out.report).toMatchObject([
      {
        label: "views",
        value: [
          expect.objectContaining({
            viewId: "view-plan",
            name: "Level 1 Floor Plan",
            viewType: "floor_plan",
            openCount: 1,
            addressedCount: 1,
            resolvedCount: 0,
            totalCount: 2,
          }),
        ],
      },
      {
        label: "list",
        value: [
          expect.objectContaining({
            id: "vm-1",
            viewId: "view-plan",
            status: "open",
            note: "Check branch duct clearance",
            modelBoundsFt: { min: { xFt: 4, yFt: 6 }, max: { xFt: 10, yFt: 6 } },
          }),
          expect.objectContaining({
            id: "vm-2",
            viewId: "view-plan",
            status: "addressed",
            note: "Corridor clear width check",
            addressedNote: "Confirmed 6 ft clear",
          }),
        ],
      },
      {
        label: "afterClear",
        value: [["vm-1", "open"]],
      },
    ]);

    expect(out.renders).toHaveLength(1);
    expect(out.renders?.[0]).toMatchObject({
      kind: "view",
      targetId: "view-plan",
      includeMarkups: true,
      monochromeSheet: true,
      modelRegionMm: expect.objectContaining({
        min: expect.any(Object),
        max: expect.any(Object),
      }),
    });

    // Apply all commands and confirm buildViewScene draws the surviving open markup.
    let applied = makeModel();
    for (const batch of out.batches) applied = runCmd(applied, batch);
    const scene = buildViewScene(applied, "view-plan", [], { includeMarkups: true }).scene;
    expect(scene.primitives.some((p) => p.kind === "stroke" && p.markupId === "vm-1")).toBe(true);
    expect(scene.primitives.some((p) => p.kind === "stroke" && p.markupId === "vm-2")).toBe(false);
  });

  it("refuses 3D views and malformed clearView filters", async () => {
    const bad3d = defineScript({
      kind: "layout",
      reads: { kinds: ["view", "drawing_item"] },
      parameters: {},
      run(ctx) {
        markups.addOnView(ctx, "view-3d", { points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }] });
      },
    });
    await expect(runScript(bad3d, { slice: sliceModel(makeModel(), bad3d.manifest.reads, [], FEATURES), values: {}, scriptHash: "vm-3d" }))
      .rejects.toThrow(/does not support 2D review markups/i);

    const badClear = defineScript({
      kind: "layout",
      reads: { kinds: ["view", "drawing_item"] },
      parameters: {},
      run(ctx) {
        // @ts-expect-error deliberate bad filter
        markups.clearView(ctx, "view-plan", { statuses: ["open"] });
      },
    });
    await expect(runScript(badClear, { slice: sliceModel(makeModel(), badClear.manifest.reads, [], FEATURES), values: {}, scriptHash: "vm-bad-clear" }))
      .rejects.toThrow(/markups\.clearView/);
  });

  it("surfaces model-view markup helpers in reference search", () => {
    const hits = (q: string) => searchReference(q).slice(0, 5).map((h) => h.name);
    expect(hits("add markup to floor plan")).toContain("markups.addOnView");
    expect(hits("which views have markups")).toContain("markups.viewsWithMarkups");
    expect(hits("list markups on a view")).toContain("markups.listView");
    expect(hits("render floor plan with markups")).toContain("markups.renderView");
    expect(hits("clear markups on a view")).toContain("markups.clearView");
  });
});
