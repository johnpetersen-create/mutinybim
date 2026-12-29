/**
 * @jest-environment node
 *
 * A script crops a saved 3D view in model coordinates (#291). `documents.view3d` took a crop box only when it
 * made the view, and `documents.setCrop` reaches a 3D view's plan rectangle but not its height. The synthetic
 * room is 10 m by 6 m by 3 m, walls 200 mm.
 */
import { DEFAULT_SETTINGS, buildViewScene, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, defineScript, documents, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();

const FEATURES = serverProtocol().features;

function apply(model: ModelState, command: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
}

async function script(model: ModelState, run: (ctx: ScriptContext) => void): Promise<ModelState> {
  const s = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run });
  const out = await withUpgradePolicy(() => true, () => runScript(s, { slice: sliceModel(model, s.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:issue-291" }));
  return (out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []).reduce(apply, model);
}

const view = (m: ModelState): ViewElement => {
  const v = m.elements["v3"];
  if (v?.kind !== "view") throw new Error("no view");
  return v;
};
const lines = (m: ModelState) => buildViewScene(m, "v3").scene.primitives.filter((p) => p.kind === "line");
const m = units.m;
const LOW_CORNER = { min: { x: m(-0.5), y: m(-0.5), z: m(0) }, max: { x: m(3.5), y: m(2.5), z: m(1.2) } };

let room: ModelState;
beforeAll(async () => {
  const empty: ModelState = { modelId: "issue-291", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  room = await script(apply(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }), (ctx) => {
    const at = (x: number, y: number) => ({ x: m(x), y: m(y) });
    building.walls(ctx, { level: "L1", points: [at(0, 0), at(10, 0), at(10, 6), at(0, 6)], closed: true, thickness: units.mm(200), height: m(3) });
    documents.view3d(ctx, { id: "v3", name: "Room", lookFrom: "south_west", projection: "orthographic" });
  });
}, 60_000);

describe("documents.setCrop3d", () => {
  it("sets the exact box from two corners in model coordinates, in any units and either order", async () => {
    const metric = await script(room, (ctx) => documents.setCrop3d(ctx, "Room", { cropBox: LOW_CORNER }));
    expect(view(metric).props?.cropBox3d).toEqual({ center: { x: 1500, y: 1000, z: 600 }, halfSize: { x: 2000, y: 1500, z: 600 }, rotationDeg: 0 });
    const swapped = await script(room, (ctx) => documents.setCrop3d(ctx, "v3", { cropBox: { min: LOW_CORNER.max, max: LOW_CORNER.min } }));
    expect(view(swapped).props?.cropBox3d).toEqual(view(metric).props?.cropBox3d);
    const feet = await script(room, (ctx) => documents.setCrop3d(ctx, "v3", { cropBox: { min: { x: units.ft(0), y: units.ft(0), z: units.ft(0) }, max: { x: units.ft(10), y: units.ft(10), z: units.ft(4) } } }));
    expect(view(feet).props?.cropBox3d).toEqual({ center: { x: 1524, y: 1524, z: 609.6 }, halfSize: { x: 1524, y: 1524, z: 609.6 }, rotationDeg: 0 });
  });

  it("stores the same box whichever way it is given, on a new view or a saved one", async () => {
    const byHalf = { center: { x: m(1.5), y: m(1), z: m(0.6) }, halfSize: { x: m(2), y: m(1.5), z: m(0.6) } };
    const saved = await script(room, (ctx) => documents.setCrop3d(ctx, "v3", { cropBox: byHalf }));
    const created = await script(room, (ctx) => void documents.view3d(ctx, { id: "v4", name: "Corner", cropBox: LOW_CORNER }));
    const v4 = created.elements["v4"];
    expect(v4?.kind === "view" ? v4.props?.cropBox3d : null).toEqual(view(saved).props?.cropBox3d);
  });

  it("clips the drawing to the box, height included, and leaves the camera until it is re-aimed", async () => {
    const cropped = await script(room, (ctx) => documents.setCrop3d(ctx, "v3", { cropBox: LOW_CORNER }));
    expect(view(cropped).props?.camera3d).toEqual(view(room).props?.camera3d);
    expect(lines(cropped).length).toBeGreaterThan(0);
    // Same plan rectangle, full height: the only difference is the 1.2 m top.
    const tall = await script(room, (ctx) => documents.setCrop3d(ctx, "v3", { cropBox: { min: LOW_CORNER.min, max: { ...LOW_CORNER.max, z: m(4) } } }));
    const paperHeight = (s: ModelState) => buildViewScene(s, "v3").scene.paper.y;
    expect(paperHeight(cropped)).toBeLessThan(paperHeight(tall));
    expect(paperHeight(tall)).toBeLessThan(paperHeight(room));

    const aimed = await script(cropped, (ctx) => documents.setCamera3d(ctx, "v3", { lookFrom: "south_west" }));
    expect(view(aimed).props?.camera3d?.target).toEqual({ x: 1500, y: 1000, z: 600 });
  });

  it("fits elements or a region out to the levels around them, and goes back to the whole model", async () => {
    const fitted = await script(room, (ctx) => documents.setCrop3d(ctx, "v3", { fitRegion: LOW_CORNER }));
    const box = view(fitted).props?.cropBox3d;
    expect((box?.center.z ?? 0) + (box?.halfSize.z ?? 0)).toBeGreaterThan(1200);
    const whole = await script(fitted, (ctx) => documents.setCrop3d(ctx, "v3", { fitModel: true }));
    expect(view(whole).props?.cropBox3d).toEqual(view(room).props?.cropBox3d);
  });

  it("turns the crop on and off without moving the box", async () => {
    const off = await script(room, (ctx) => documents.setCrop3d(ctx, "v3", { cropView: false, showCropBox: false }));
    expect(view(off).props).toMatchObject({ cropView: false, showCropBox: false, cropBox3d: view(room).props?.cropBox3d });
  });

  it("refuses a plan, a locked view, two boxes at once, half a box and an empty change, in words", async () => {
    const refused = (model: ModelState, run: (ctx: ScriptContext) => void) => script(model, run).then(() => "", (e: Error) => e.message);
    const plan = await script(room, (ctx) => void documents.planView(ctx, { id: "p1", level: "L1", name: "Plan" }));
    expect(await refused(plan, (ctx) => documents.setCrop3d(ctx, "p1", { cropBox: LOW_CORNER }))).toMatch(/not a 3D view\. Use documents\.setCrop/);
    const locked = await script(room, (ctx) => documents.setView(ctx, "v3", { locked: true }));
    expect(await refused(locked, (ctx) => documents.setCrop3d(ctx, "v3", { cropBox: LOW_CORNER }))).toMatch(/locked/i);
    expect(await refused(room, (ctx) => documents.setCrop3d(ctx, "v3", { cropBox: LOW_CORNER, fitModel: true }))).toMatch(/takes one of/);
    expect(await refused(room, (ctx) => documents.setCrop3d(ctx, "v3", { cropBox: { min: LOW_CORNER.min } as never }))).toMatch(/both corners/);
    expect(await refused(room, (ctx) => documents.setCrop3d(ctx, "v3", {}))).toMatch(/give a cropBox/);
  });
});
