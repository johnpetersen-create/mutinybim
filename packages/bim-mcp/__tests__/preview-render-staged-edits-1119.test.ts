/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * #1119: Preview renders (`documents.renderSheet` / `documents.renderView`) during `bim_run_script`
 * render the staged working model (including staged edits such as hiding `load_point` via merged
 * `categoryOverrides`), flag `staged_preview: true`, and leave the saved model revision untouched
 * until `bim_apply_output`.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  buildSheetSceneFor,
  buildViewScene,
  planCommit,
  sceneToSvg,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { hostDecidedApproval } from "../src/approvals";
import { callCore } from "../src/examples";
import type { ScriptRenderedImage } from "../src/host";
import { createLocalHost, LOCAL_RUNS_WHERE, startInMemoryModelServer } from "../src/local";
import { LOCAL_PROJECT_ID, LOCAL_SCHEMAS } from "../src/schemas";
import { renderScriptRequests } from "../src/scripts/render-images";
import { createBimToolServer } from "../src/server";
import { withSuiteRunner } from "../testing/local-runner";

const repoRoot = resolve(__dirname, "../../..");
const runner = withSuiteRunner(repoRoot);
const FT = 304.8;
const IN = 25.4;

let seq = 0;
function commit(model: ModelState, command: Command): ModelState {
  const res = withUpgradePolicy(
    () => true,
    () =>
      planCommit(
        model,
        [],
        {
          idempotencyKey: `mcp-1119-${++seq}`,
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

function seedLoadPointModel(modelId: string): ModelState {
  let m: ModelState = { modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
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
    points: [{ hostId: "d-s1", port: "start", connectionType: "FD3", mark: "FD3-1" }],
  } as Command);
  m = commit(m, {
    type: "create_view",
    viewId: "v-plan",
    viewType: "floor_plan",
    name: "Level 1 Plumbing",
    props: {
      level: "Level 1",
      discipline: "plumbing",
      scale: 48,
      categoryOverrides: { pipe: { halftone: true } },
    },
  } as Command);
  m = commit(m, { type: "create_sheet", sheetId: "sh-1", number: "P-101", name: "Plumbing Plan" } as Command);
  m = commit(m, { type: "place_viewport", viewportId: "vp-1", sheetId: "sh-1", viewId: "v-plan", center: { x: 400, y: 300 } } as Command);
  return m;
}

describe("#1119 preview renders reflect staged edits while leaving saved revision untouched", () => {
  const modelId = "preview-staged-1119";
  const models = startInMemoryModelServer();
  const client = new Client({ name: modelId, version: "1.0.0" });
  const host = createLocalHost({ server: models, repoRoot, runner });
  const renderedModels: ModelState[] = [];
  const renderedBatches: (readonly ScriptRenderedImage[])[] = [];

  beforeAll(async () => {
    installFirstPartyAddOns();
    await models.seed(seedLoadPointModel(modelId));
    const server = createBimToolServer({
      schemas: LOCAL_SCHEMAS,
      runsWhere: LOCAL_RUNS_WHERE,
      host: {
        ...host,
        approvals: hostDecidedApproval,
        async renderImages(_extra, _args, preview, requests) {
          renderedModels.push(preview);
          const images = await renderScriptRequests(preview, requests);
          renderedBatches.push(images);
          return images;
        },
      },
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    expect(await runner.availability()).toMatchObject({ ok: true });
  });

  afterAll(async () => {
    host.dispose();
    await client.close();
    await models.close();
  });

  it("renders staged view/sheet edits in preview, preserves existing categoryOverrides, and leaves saved revision intact until apply", async () => {
    const initialHead = (await models.head(modelId))!;
    const initialRev = initialHead.revision;

    // 1. Read-only baseline render.
    const baselineSource = `
      import { defineScript, documents } from "@permitzip/bim-script";
      export default defineScript({
        kind: "layout",
        reads: { kinds: ["view", "sheet", "viewport"] },
        parameters: {},
        run(ctx) {
          documents.renderView(ctx, "v-plan", { maxPx: 500 });
          documents.renderSheet(ctx, "P-101", { maxPx: 500 });
        },
      });
    `;
    const baseline = await callCore(client, "bim_run_script", {
      model_id: modelId,
      project_id: LOCAL_PROJECT_ID,
      script: { source: baselineSource },
    });
    expect(baseline.status).toBe("reported");
    const baselineMeta = baseline.rendered_images as Array<{ kind: string; staged_preview?: boolean }>;
    expect(baselineMeta).toHaveLength(2);
    expect(baselineMeta[0]?.staged_preview).toBeUndefined();
    expect(baselineMeta[1]?.staged_preview).toBeUndefined();
    const baselineModel = renderedModels.at(-1)!;
    expect(sceneToSvg(buildViewScene(baselineModel, "v-plan").scene)).toContain("FD3-1");
    expect(sceneToSvg(buildSheetSceneFor(baselineModel, "sh-1", { projectName: "Test" }))).toContain("FD3-1");
    const baselinePngs = renderedBatches.at(-1)!;

    // 2. Preview script that hides load points via merged categoryOverrides AND renders view + sheet.
    const editSource = `
      import { defineScript, documents } from "@permitzip/bim-script";
      export default defineScript({
        kind: "layout",
        reads: { kinds: ["view", "sheet", "viewport"] },
        parameters: {},
        run(ctx) {
          ctx.label("Hide load points on Level 1 Plumbing");
          documents.setView(ctx, "v-plan", { categoryOverrides: { load_point: { visible: false } } });
          documents.renderView(ctx, "v-plan", { maxPx: 500 });
          documents.renderSheet(ctx, "P-101", { maxPx: 500 });
        },
      });
    `;
    const preview = await callCore(client, "bim_run_script", {
      model_id: modelId,
      project_id: LOCAL_PROJECT_ID,
      script: { source: editSource },
    });
    expect(preview.status).toBe("previewed");
    const previewMeta = preview.rendered_images as Array<{ kind: string; staged_preview?: boolean }>;
    expect(previewMeta).toHaveLength(2);
    expect(previewMeta[0]?.staged_preview).toBe(true);
    expect(previewMeta[1]?.staged_preview).toBe(true);

    // The rendered preview model reflects the staged edits and preserved existing pipe override.
    const stagedModel = renderedModels.at(-1)!;
    const stagedView = stagedModel.elements["v-plan"];
    expect(stagedView?.kind === "view" ? stagedView.props?.categoryOverrides : undefined).toEqual({
      pipe: { halftone: true },
      load_point: { visible: false },
    });
    expect(sceneToSvg(buildViewScene(stagedModel, "v-plan").scene)).not.toContain("FD3-1");
    expect(sceneToSvg(buildSheetSceneFor(stagedModel, "sh-1", { projectName: "Test" }))).not.toContain("FD3-1");

    // Preview PNG bytes visibly differ from the saved baseline PNG bytes.
    const previewPngs = renderedBatches.at(-1)!;
    expect(Buffer.compare(previewPngs[0]!.png, baselinePngs[0]!.png)).not.toBe(0);
    expect(Buffer.compare(previewPngs[1]!.png, baselinePngs[1]!.png)).not.toBe(0);

    // Saved model revision is completely untouched during preview!
    const stillSaved = (await models.head(modelId))!;
    expect(stillSaved.revision).toBe(initialRev);
    const savedViewBefore = stillSaved.elements["v-plan"];
    expect(savedViewBefore?.kind === "view" ? savedViewBefore.props?.categoryOverrides : undefined).toEqual({
      pipe: { halftone: true },
    });
    expect(sceneToSvg(buildViewScene(stillSaved, "v-plan").scene)).toContain("FD3-1");

    // 3. Apply and verify the saved model now matches the preview.
    const applyArgs = (preview.apply_with as { args: Record<string, unknown> }).args;
    expect(await callCore(client, "bim_apply_output", applyArgs)).toMatchObject({ status: "saved" });
    const afterApply = (await models.head(modelId))!;
    expect(afterApply.revision).toBeGreaterThan(initialRev);
    const savedViewAfter = afterApply.elements["v-plan"];
    expect(savedViewAfter?.kind === "view" ? savedViewAfter.props?.categoryOverrides : undefined).toEqual({
      pipe: { halftone: true },
      load_point: { visible: false },
    });
    expect(sceneToSvg(buildViewScene(afterApply, "v-plan").scene)).not.toContain("FD3-1");
  });
});
