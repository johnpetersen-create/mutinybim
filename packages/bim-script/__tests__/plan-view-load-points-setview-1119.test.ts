/**
 * @jest-environment node
 *
 * #1119:
 * - Plan views hide load points via `hide: ["load_point"]`, `categoryOverrides: { load_point: { visible: false } }`,
 *   view templates locking `category_overrides`, and `hideElements: [loadPointId]`.
 * - `documents.setView(ctx, view, { categoryOverrides })` merges into existing overrides instead of dropping them,
 *   supports clearing one category with `{ [cat]: null }`, and clears all overrides with `{}` or `null`.
 */
import "@permitzip/bim-pack-plumbing";
import {
  DEFAULT_SETTINGS,
  buildSheetSceneFor,
  buildViewScene,
  gatedRecordFeatures,
  planCommit,
  sceneToSvg,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { checkScriptOutput, defineScript, documents, runScript, sliceModel, units } from "../src";

const FT = 304.8;
const IN = 25.4;
const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

let seq = 0;
function commit(model: ModelState, command: Command): ModelState {
  const res = withUpgradePolicy(
    () => true,
    () =>
      planCommit(
        model,
        [],
        {
          idempotencyKey: `lp-script-1119-${++seq}`,
          baseRevision: model.revision,
          actor: { id: "avery", name: "Avery", kind: "human" },
          command,
        },
        () => "2026-12-30T00:00:00.000Z",
      ),
  );
  if (!res.ok) throw new Error(`${command.type}: ${res.error.message}`);
  return res.model;
}

function seedModel(): { model: ModelState; lp1Id: string; lp2Id: string } {
  let m: ModelState = { modelId: "lp-script-1119", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = commit(m, { type: "save_connection_type", entry: { designator: "FD3", trade: "plumbing", description: "Floor drain", quantities: { dfu: 5 } } } as Command);
  m = commit(m, {
    type: "route_run",
    idPrefix: "d",
    levelId: "lvl-1",
    domain: "pipe",
    size: { shape: "pipe", nominalMm: 3 * IN, material: "pvc" },
    elevationMm: -2 * FT,
    system: { id: "san", kind: "sanitary" },
    points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }],
  } as Command);
  m = commit(m, {
    type: "create_load_point",
    points: [
      { hostId: "d-s1", port: "start", connectionType: "FD3", mark: "FD3-1" },
      { hostId: "d-s1", port: "end", connectionType: "FD3", mark: "FD3-2" },
    ],
  } as Command);
  m = commit(m, {
    type: "create_view",
    viewId: "v-plan",
    viewType: "floor_plan",
    name: "Level 1 Plumbing Plan",
    props: {
      level: "Level 1",
      discipline: "plumbing",
      scale: 48,
      categoryOverrides: { pipe: { halftone: true }, "service:sanitary": { detailLevel: "fine" } },
    },
  } as Command);
  m = commit(m, { type: "create_sheet", sheetId: "sh-1", number: "P-101", name: "Plumbing Plan" } as Command);
  m = commit(m, { type: "place_viewport", viewportId: "vp-1", sheetId: "sh-1", viewId: "v-plan", center: { x: 400, y: 300 } } as Command);
  const loadPoints = Object.values(m.elements).filter((e) => e.kind === "load_point");
  const lp1 = loadPoints.find((e) => e.mark === "FD3-1");
  const lp2 = loadPoints.find((e) => e.mark === "FD3-2");
  if (!lp1 || !lp2) throw new Error("Missing seeded load points");
  return { model: m, lp1Id: lp1.id, lp2Id: lp2.id };
}

async function applyScript(model: ModelState, run: Parameters<typeof defineScript>[0]["run"]): Promise<ModelState> {
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["view", "view_template", "sheet", "viewport", "load_point", "run_segment", "mep_system"] },
    parameters: {},
    run,
  });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: `sha256:lp-1119-${++seq}` });
  if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
  let after: ModelState | null = null;
  const checked = checkScriptOutput(model, out, { features, onAfterEdits: (m) => { after = m; } });
  if (!checked.ok || !after) throw new Error(`Script refused: ${JSON.stringify(checked)}`);
  return after;
}

const planSvg = (m: ModelState) => sceneToSvg(buildViewScene(m, "v-plan").scene);
const sheetSvg = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, "sh-1", { projectName: "Test" }));
const viewOverrides = (m: ModelState) => {
  const v = m.elements["v-plan"];
  return v?.kind === "view" ? v.props?.categoryOverrides : undefined;
};

describe("#1119 documents.setView categoryOverrides merge and load_point visibility", () => {
  it("merges categoryOverrides without dropping existing entries, clears individual categories with null, and clears all with {} or null", async () => {
    const { model } = seedModel();
    expect(planSvg(model)).toContain("FD3-1");
    expect(planSvg(model)).toContain("FD3-2");

    // Adding load_point override preserves existing pipe and service:sanitary overrides.
    const merged = await applyScript(model, (ctx) => {
      documents.setView(ctx, "v-plan", { categoryOverrides: { load_point: { visible: false } } });
    });
    expect(viewOverrides(merged)).toEqual({
      pipe: { halftone: true },
      "service:sanitary": { detailLevel: "fine" },
      load_point: { visible: false },
    });
    expect(planSvg(merged)).not.toContain("FD3-1");
    expect(planSvg(merged)).not.toContain("FD3-2");
    expect(sheetSvg(merged)).not.toContain("FD3-1");

    // Two consecutive setView calls in one script accumulate overrides and allow null removal of one key.
    const chained = await applyScript(merged, (ctx) => {
      documents.setView(ctx, "v-plan", { categoryOverrides: { duct: { singleLineBelow: units.in(6) } } });
      documents.setView(ctx, "v-plan", { categoryOverrides: { pipe: null } });
    });
    expect(viewOverrides(chained)).toEqual({
      "service:sanitary": { detailLevel: "fine" },
      load_point: { visible: false },
      duct: { singleLineBelowMm: 152.4 },
    });

    // Empty object {} clears all overrides.
    const clearedEmpty = await applyScript(chained, (ctx) => {
      documents.setView(ctx, "v-plan", { categoryOverrides: {} });
    });
    expect(viewOverrides(clearedEmpty)).toBeUndefined();
    expect(planSvg(clearedEmpty)).toContain("FD3-1");

    // Explicit null clears all overrides.
    const clearedNull = await applyScript(chained, (ctx) => {
      documents.setView(ctx, "v-plan", { categoryOverrides: null });
    });
    expect(viewOverrides(clearedNull)).toBeUndefined();
    expect(planSvg(clearedNull)).toContain("FD3-1");
  });

  it("hides load points via setView hide: ['load_point'], hideElements, and viewTemplate locking category_overrides", async () => {
    const { model, lp1Id } = seedModel();

    const byHide = await applyScript(model, (ctx) => {
      documents.setView(ctx, "v-plan", { hide: ["load_point"] });
    });
    expect(planSvg(byHide)).not.toContain("FD3-1");
    expect(planSvg(byHide)).not.toContain("FD3-2");
    expect(sheetSvg(byHide)).not.toContain("FD3-1");

    const byElement = await applyScript(model, (ctx) => {
      documents.setView(ctx, "v-plan", { hideElements: [lp1Id] });
    });
    expect(planSvg(byElement)).not.toContain("FD3-1");
    expect(planSvg(byElement)).toContain("FD3-2");
    expect(sheetSvg(byElement)).not.toContain("FD3-1");
    expect(sheetSvg(byElement)).toContain("FD3-2");

    const byTemplateOverride = await applyScript(model, (ctx) => {
      const tpl = documents.viewTemplate(ctx, {
        name: "Plumbing No Load Points",
        viewTypes: ["floor_plan"],
        locks: ["category_overrides"],
        categoryOverrides: { load_point: { visible: false } },
      });
      documents.applyViewTemplate(ctx, "v-plan", tpl);
    });
    expect(planSvg(byTemplateOverride)).not.toContain("FD3-1");
    expect(sheetSvg(byTemplateOverride)).not.toContain("FD3-1");

    const byTemplateHide = await applyScript(model, (ctx) => {
      const tpl = documents.viewTemplate(ctx, {
        name: "Plumbing Hide Load Points",
        viewTypes: ["floor_plan"],
        locks: ["category_overrides"],
        hide: ["load_point"],
      });
      documents.applyViewTemplate(ctx, "v-plan", tpl);
    });
    expect(planSvg(byTemplateHide)).not.toContain("FD3-1");
    expect(sheetSvg(byTemplateHide)).not.toContain("FD3-1");
  });
});
