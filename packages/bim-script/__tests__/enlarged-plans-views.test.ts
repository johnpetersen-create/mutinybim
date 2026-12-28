/**
 * @jest-environment node
 *
 * Script API coverage for Revit-style enlarged plans, live parametric callouts,
 * sections, elevations, and crop boxes (`documents.enlargedPlan`, `callout`,
 * `sectionView`, `elevationView`, `setCrop`), plus `bim_script_reference` lookup.
 */
import { DEFAULT_SETTINGS, calloutHead, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, documents, kitDeclarations, runScript, searchReference, sliceModel, units } from "../src";

const FT = 304.8;

function baseModel(): ModelState {
  let m: ModelState = { modelId: "script-views", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const r = executeCommand(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

describe("documents enlargedPlan, callout, sectionView, elevationView, setCrop", () => {
  it("runs a script creating an overall plan, enlarged plan with live callout, section, elevation, and sheets", async () => {
    const model = baseModel();
    const script = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        const overall = documents.planView(ctx, {
          level: "L1",
          name: "Level 1 - Plumbing",
          discipline: "plumbing",
          scale: 96,
          crop: { from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(60), y: units.ft(40) } },
          id: "v-overall",
        });
        const { viewId: enlarged } = documents.enlargedPlan(ctx, {
          parent: overall,
          name: "Enlarged Restroom Plan",
          from: { x: units.ft(10), y: units.ft(10) },
          to: { x: units.ft(22), y: units.ft(20) },
          scale: 24,
          id: "v-enlarged",
          calloutId: "co-enlarged",
          showLabel: false,
        });
        const sec = documents.sectionView(ctx, {
          name: "Section A-A",
          level: "L1",
          from: { x: units.ft(5), y: units.ft(15) },
          to: { x: units.ft(50), y: units.ft(15) },
          direction: 1,
          depth: units.ft(15),
          scale: 48,
          id: "v-sec",
        });
        const elev = documents.elevationView(ctx, {
          name: "Restroom North Elevation",
          level: "L1",
          from: { x: units.ft(10), y: units.ft(12) },
          to: { x: units.ft(22), y: units.ft(12) },
          direction: 1,
          depth: units.ft(8),
          scale: 24,
          id: "v-elev",
        });
        documents.setCrop(ctx, elev, { depth: units.ft(10) });

        // Also test standalone callout referencing an existing view
        documents.callout(ctx, {
          view: overall,
          target: sec,
          from: { x: units.ft(30), y: units.ft(10) },
          to: { x: units.ft(40), y: units.ft(20) },
          label: "SEC",
          id: "co-sec",
        });

        const p401 = documents.sheet(ctx, { number: "P-401", name: "Enlarged Plumbing Plans", id: "s-p401" });
        documents.place(ctx, p401, enlarged, { x: units.mm(250), y: units.mm(250) }, 24);
        documents.place(ctx, p401, elev, { x: units.mm(600), y: units.mm(250) }, 24);
      },
    });

    const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:enlarged-plans" });
    const commands = out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : [];
    let m = model;
    for (const cmd of commands) {
      const r = executeCommand(m, cmd as Command);
      if (!r.ok) throw new Error(`Command ${(cmd as Command).type} failed: ${r.error.message}`);
      m = r.model;
    }

    const enlargedView = m.elements["v-enlarged"] as ViewElement;
    expect(enlargedView.viewType).toBe("floor_plan");
    expect(enlargedView.props?.scale).toBe(24);
    expect(calloutHead(m, { viewId: "v-enlarged" })).toMatchObject({ top: "1", bottom: "P-401", resolved: true });

    const elevView = m.elements["v-elev"] as ViewElement;
    expect(elevView.viewType).toBe("elevation");
    expect(elevView.props?.section?.depthMm).toBe(Math.round(10 * FT * 1000) / 1000);
    expect(calloutHead(m, { viewId: "v-elev" })).toMatchObject({ top: "2", bottom: "P-401", resolved: true });

    const secView = m.elements["v-sec"] as ViewElement;
    expect(secView.viewType).toBe("section");
    expect(m.elements["co-enlarged"]).toMatchObject({
      kind: "drawing_item",
      callout: { viewId: "v-enlarged", showLabel: false },
    });
    expect(m.elements["co-sec"]?.kind).toBe("drawing_item");
  });

  it.each(["sectionView", "elevationView"] as const)("requires a parent plan for a source-only %s mark", async (method) => {
    const script = defineScript({
      kind: "layout", reads: { levels: true }, parameters: {},
      run(ctx) {
        documents[method](ctx, {
          name: "Without parent", markOnSourceOnly: true,
          from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(10), y: units.ft(0) },
        });
      },
    });
    await expect(runScript(script, {
      slice: sliceModel(baseModel(), script.manifest.reads, [], Object.values(PROTOCOL_FEATURES)),
      values: {}, scriptHash: "no-parent",
    })).rejects.toThrow("markOnSourceOnly requires referencingView");
  });

  it("can move a plan marker off a filtered section and scope a new elevation independently", async () => {
    const model = baseModel();
    const script = defineScript({
      kind: "layout", reads: { levels: true }, parameters: {},
      run(ctx) {
        const cut = { from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(10), y: units.ft(0) } };
        const section = documents.sectionView(ctx, { ...cut, name: "Section", id: "old", level: "L1" });
        documents.setView(ctx, section, { level: null, markerLevelId: "L1" });
        documents.elevationView(ctx, { ...cut, name: "Elevation", id: "new", markerLevelId: "L1" });
      },
    });
    const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], Object.values(PROTOCOL_FEATURES)), values: {}, scriptHash: "marker-level" });
    let m = model;
    for (const cmd of out.kind === "edits" ? out.batches : []) {
      const r = withUpgradePolicy(() => true, () => executeCommand(m, cmd));
      if (!r.ok) throw new Error(r.error.message);
      m = r.model;
    }
    for (const id of ["old", "new"]) {
      const v = m.elements[id];
      if (v?.kind !== "view") throw new Error("Missing vertical view");
      expect(v.props?.markerLevelId).toBe("L1");
      expect(v.props?.level).toBeUndefined();
      expect(v.partition?.level).not.toBe("Level 1");
    }
  });

  it("setCrop fit: true measures a saved section again after more is modeled, and refuses a crop box beside it", async () => {
    const model = baseModel();
    const script = (spec: Parameters<typeof documents.setCrop>[2]) => defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        const section = documents.sectionView(ctx, { name: "Section", from: { x: units.ft(-5), y: units.ft(0) }, to: { x: units.ft(5), y: units.ft(0) }, id: "v-sec" });
        building.column(ctx, { level: "L1", at: { x: units.ft(0), y: units.ft(5) }, height: units.ft(48) });
        documents.setCrop(ctx, section, spec);
      },
    });
    const run = async (spec: Parameters<typeof documents.setCrop>[2]) => {
      const s = script(spec);
      const out = await runScript(s, { slice: { ...sliceModel(model, s.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "sha256:fit-crop" });
      let m = model;
      for (const cmd of out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []) {
        const r = withUpgradePolicy(() => true, () => executeCommand(m, cmd));
        if (!r.ok) throw new Error(r.error.message);
        m = r.model;
      }
      const view = m.elements["v-sec"];
      if (view?.kind !== "view") throw new Error("no section");
      return [view.cropMin.y, view.cropMax.y].map((y) => Math.round((y / FT) * 100) / 100);
    };
    expect(await run({ showCropBox: true })).toEqual([-0.5, 30]);
    expect(await run({ fit: true })).toEqual([-0.5, 58]);
    await expect(run({ fit: true, from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(9), y: units.ft(9) } })).rejects.toThrow("not both");
  });

  it("documents enlargedPlan, callout, sectionView, elevationView and setCrop in bim_script_reference", () => {
    for (const q of ["fit crop to content", "blank view", "content cut off"]) expect(searchReference(q).slice(0, 5).map((e) => e.name)).toContain("documents.setCrop");
    for (const q of ["enlarged plan", "callout", "elevation", "section", "crop"]) {
      const hits = searchReference(q);
      expect(hits.length).toBeGreaterThan(0);
    }
    const names = searchReference("enlarged plan").map((e) => e.name);
    expect(names).toContain("documents.enlargedPlan");
    expect(names).toContain("documents.callout");

    const dts = kitDeclarations();
    expect(dts).toContain("export interface CropBoxSpec");
    expect(dts).toContain("export interface VerticalViewSpec");
    expect(dts).toContain("export interface EnlargedPlanSpec");
    expect(dts).toContain("export interface CalloutRefSpec");
    expect(dts).toContain("crop?: { from: PlanPoint; to: PlanPoint }");
  });
});
