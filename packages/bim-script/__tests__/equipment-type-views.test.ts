// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { MeshCache } from "@permitzip/bim-geometry";
import { asElementId, asRevision, buildSheetSceneFor, DEFAULT_SETTINGS, DIAGRAM_OPEN_KINDS_FEATURE, evaluateDiagram, executeCommand, partViewEdges, partViewLinework, sceneToSvg, setPartMeshProvider, sheetProof, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { defineScript, documents, parts, runScript, sliceModel, units } from "../src";

const { mm } = units;
const kind = "mechanical.equipment_views";
const empty: ModelState = { modelId: "type-review", revision: asRevision(0), connections: [], elements: {}, settings: DEFAULT_SETTINGS };
function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}
function cabinet(length: number) {
  const part = parts.part("Cabinet", { type: "A", category: "mechanical_equipment" });
  part.box({ length: mm(length), width: mm(400), height: mm(1200) });
  return { typeId: "cabinet", definition: part.build() };
}
const save = (length: number): Command => ({ type: "save_part_types", types: [cabinet(length)] });
const draw = (model: ModelState) => sceneToSvg(buildSheetSceneFor(model, "s", { projectName: "" }));
installFirstPartyAddOns();
afterEach(() => setPartMeshProvider(null));

it("prints a saved part type on a live sheet without a level, equipment instance or stored drawing items", async () => {
  const saved = apply(empty, save(800));
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      expect(documents.diagramKinds(ctx).map((d) => d.kind)).toContain(kind);
      const view = documents.diagram(ctx, { id: "v", name: "Equipment review", kind, hints: { roots: ["cabinet"] } });
      const sheet = documents.sheet(ctx, { id: "s", number: "TEST-1", name: "Equipment review" });
      documents.place(ctx, sheet, view, { x: mm(300), y: mm(220) });
    },
  });
  const output = await runScript(script, { slice: { ...sliceModel(saved, script.manifest.reads), features: [DIAGRAM_OPEN_KINDS_FEATURE] }, values: {}, scriptHash: "type-review" });
  if (output.kind !== "edits") throw new Error("Expected a sheet.");
  const model = output.batches.reduce(apply, saved);
  expect(Object.values(model.elements).map((e) => e.kind).sort()).toEqual(["part_type", "sheet", "view", "viewport"]);
  const view = model.elements["v"];
  if (view?.kind !== "view") throw new Error("Expected the view.");
  const picture = () => evaluateDiagram(model.elements, view, "imperial");
  expect(picture()?.items.some((i) => i.shape === "line")).toBe(false);
  const waiting = draw(model);
  expect(waiting).toContain("WAITING");
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  // The authority can save the viewport before a client has loaded its mesh provider.
  const warm = output.batches.reduce(apply, saved);
  const viewport = (m: ModelState) => Object.values(m.elements).find((e) => e.kind === "viewport");
  expect(viewport(warm)?.size).toEqual(viewport(model)?.size);
  expect(sheetProof(model, "s").findings.filter((f) => f.kind === "viewport_overhang")).toEqual([]);
  const rendered = picture();
  expect(rendered?.reads).toEqual(["cabinet"]);
  expect(rendered?.items.filter((i) => i.shape === "line").length).toBeGreaterThanOrEqual(21);
  const svg = draw(model);
  expect(svg).not.toEqual(waiting);
  for (const label of ["PLAN", "FRONT", "SIDE", "ISOMETRIC", "CABINET"]) expect(svg).toContain(label);
  const larger = apply(model, save(1600));
  expect(draw(larger)).not.toEqual(svg);
  expect(draw(model)).toEqual(svg);
});

it("keeps a missing type or ambiguous list from drawing another cabinet", () => {
  const model = apply(empty, save(800));
  for (const roots of [["missing"], ["cabinet", "missing"]]) {
    const picture = evaluateDiagram(model.elements, { id: asElementId("v"), props: { diagram: { kind, hints: { roots } } } }, "imperial");
    expect(picture?.items).toEqual([]);
  }
});

it("prepares a generic part once and matches all four editor projections", async () => {
  const cache = new MeshCache(await nodeManifoldEngine());
  let reads = 0;
  setPartMeshProvider({
    get(key, program) { reads++; return cache.get(key, program); },
    pieces(key, program, options) { return cache.pieces(key, program, options); },
  });
  const part = parts.part("Bench", { type: "B", category: "generic" });
  part.box({ length: mm(1800), width: mm(400), height: mm(460) });
  const def = part.build();
  const drawings = partViewEdges(def, ["plan", "front", "side", "isometric"]);
  expect(reads).toBe(1);
  expect(drawings).toHaveLength(4);
  for (const { view, visible, min, max } of drawings) {
    expect(visible.length).toBeGreaterThan(0);
    expect(partViewLinework(def, view)).toMatchObject({ visible, min, max });
  }
});
