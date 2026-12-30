/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Plan option & kit setter for hiding marks of unplaced views, plus editing
 * `showInDisciplines` on sections and elevations (#1294).
 */
import {
  DEFAULT_SETTINGS,
  executeCommand,
  planReferenceViews,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
  type ViewElement,
} from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import {
  building,
  defineScript,
  documents,
  runScript,
  sliceModel,
  units,
  type ScriptDefinition,
  type ScriptOutput,
} from "../src";

const { ft, mm } = units;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

function emptyModel(): ModelState {
  return {
    modelId: "plan-marks-1294",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function runCmds(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}

async function exec(model: ModelState, script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:plan-marks-1294" }));
}

async function apply(model: ModelState, script: ScriptDefinition): Promise<{ model: ModelState; reports: Record<string, unknown> }> {
  const res = await exec(model, script);
  if (res.kind !== "edits") throw new Error(`Script failed: ${JSON.stringify(res)}`);
  const next = runCmds(model, res.batches);
  const reports: Record<string, unknown> = {};
  for (const r of res.report ?? []) reports[r.label] = r.value;
  return { model: next, reports };
}

describe("plan mark visibility and showInDisciplines kit setters (#1294)", () => {
  it("hides unplaced marks via planView/setView/viewTemplate and edits showInDisciplines on elevations", async () => {
    const setup = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["view", "sheet", "viewport", "view_template"] },
      parameters: {},
      run(ctx) {
        const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
        const plumb = documents.planView(ctx, {
          level: l1,
          name: "Level 1 - Plumbing",
          discipline: "plumbing",
          scale: 48,
          crop: { from: at(0, 0), to: at(30, 30) },
          hideUnplacedMarks: true,
        });
        const arch = documents.planView(ctx, {
          level: l1,
          name: "Level 1 - Arch",
          discipline: "architecture",
          scale: 48,
          crop: { from: at(0, 0), to: at(30, 30) },
        });
        const elevUnplaced = documents.elevationView(ctx, {
          name: "Unplaced Arch Elev",
          from: at(4, 10),
          to: at(20, 10),
          direction: 1,
          depth: ft(10),
          discipline: "architecture",
        });
        const elevPlaced = documents.elevationView(ctx, {
          name: "Placed Arch Elev",
          from: at(4, 18),
          to: at(20, 18),
          direction: 1,
          depth: ft(10),
          discipline: "architecture",
          showInDisciplines: ["architecture"],
        });
        const secHidden = documents.sectionView(ctx, {
          name: "Hidden Section",
          from: at(4, 24),
          to: at(20, 24),
          direction: 1,
          depth: ft(10),
          showInDisciplines: [],
        });
        const sh = documents.sheet(ctx, { number: "A-301", name: "Elevations" });
        documents.place(ctx, sh, elevPlaced, { x: mm(200), y: mm(200) });
        ctx.report("ids", { plumb, arch, elevUnplaced, elevPlaced, secHidden });
        ctx.report("plumbSettings", documents.viewSettings(ctx, plumb));
        ctx.report("elevSettings", documents.viewSettings(ctx, elevPlaced));
      },
    });

    const { model: m1, reports: r1 } = await apply(emptyModel(), setup);
    const ids = r1.ids as { plumb: string; arch: string; elevUnplaced: string; elevPlaced: string; secHidden: string };
    expect((r1.plumbSettings as { hideUnplacedMarks: boolean }).hideUnplacedMarks).toBe(true);
    expect((r1.elevSettings as { showInDisciplines: readonly string[] | null }).showInDisciplines).toEqual(["architecture"]);

    // On plumbing plan: elevUnplaced hidden by hideUnplacedMarks, elevPlaced hidden by showInDisciplines: ["architecture"], secHidden hidden by showInDisciplines: [].
    expect(planReferenceViews(m1, m1.elements[ids.plumb] as ViewElement).map((v) => v.id)).toEqual([]);
    // On arch plan: both elevUnplaced and elevPlaced show; secHidden is hidden by showInDisciplines: [].
    expect(planReferenceViews(m1, m1.elements[ids.arch] as ViewElement).map((v) => v.id).sort()).toEqual([ids.elevPlaced, ids.elevUnplaced].sort());

    // Now use setView to clear showInDisciplines on elevPlaced (so plumbing sees it since it IS placed) and enable hideUnplacedMarks on arch.
    const edit = defineScript({
      kind: "edit",
      reads: { levels: true, kinds: ["view", "sheet", "viewport", "view_template"] },
      parameters: {},
      run(ctx) {
        documents.setView(ctx, ids.elevPlaced, { showInDisciplines: null });
        documents.setView(ctx, ids.arch, { hideUnplacedMarks: true });
        documents.setView(ctx, ids.secHidden, { showInDisciplines: ["architecture"] });
        ctx.report("elevAfter", documents.viewSettings(ctx, ids.elevPlaced));
      },
    });
    const { model: m2, reports: r2 } = await apply(m1, edit);
    expect((r2.elevAfter as { showInDisciplines: readonly string[] | null }).showInDisciplines).toBeNull();
    expect(planReferenceViews(m2, m2.elements[ids.plumb] as ViewElement).map((v) => v.id)).toEqual([ids.elevPlaced]);
    expect(planReferenceViews(m2, m2.elements[ids.arch] as ViewElement).map((v) => v.id)).toEqual([ids.elevPlaced]);

    // Refuses showInDisciplines on a plan view.
    const bad = defineScript({
      kind: "edit",
      reads: { levels: true, kinds: ["view"] },
      parameters: {},
      run(ctx) {
        documents.setView(ctx, ids.plumb, { showInDisciplines: ["plumbing"] });
      },
    });
    await expect(exec(m2, bad)).rejects.toThrow("showReferenceDisciplines");
  });
});
