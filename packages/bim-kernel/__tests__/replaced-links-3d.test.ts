/**
 * @jest-environment node
 *
 * Which linked copies a printed 3D view leaves out, for three records the
 * kernel alone decides: one object of ours made from several linked parts,
 * a duct run whose fittings leave nothing of it to print, and the note an
 * import leaves about itself.
 */
import {
  DEFAULT_SETTINGS, asRevision, buildViewScene, executeCommand, ifcImportOf, ifcImportRecord, replacedGlobalIds, straightPiece, withUpgradePolicy,
  type BimElement, type Command, type LinkedSurfaceElement, type LinkedSurfaceSource, type ModelState, type RunSegment,
} from "../src";

const run = (model: ModelState, command: object): ModelState => {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command as Command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
};
const EMPTY: ModelState = { modelId: "m-replaced", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const VIEW = { type: "create_3d_view", viewId: "v3", name: "3D", lookFrom: "south_west", cropBox: { center: { x: 3000, y: 0, z: 1500 }, halfSize: { x: 5000, y: 4000, z: 3000 }, rotationDeg: 0 } };
const START = run(run(EMPTY, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 }), VIEW);
const from = (model: ModelState, id: string, provenance: object): ModelState =>
  ({ ...model, elements: { ...model.elements, [id]: { ...model.elements[id], provenance: { ifcReferenceId: "link-1", source: "v1", ...provenance } } as unknown as BimElement } });
const picture = (model: ModelState, ...linked3d: LinkedSurfaceSource[]) => buildViewScene(model, "v3", [], { linked3d }).scene.primitives;
const linkOf = (id: string, elements: readonly LinkedSurfaceElement[]): LinkedSurfaceSource => ({ linkId: id, modelId: id, versionId: id === "link-1" ? "v1" : "o1", label: "Made up", discipline: "architecture", elements });
const piece = (globalId: string, box: LinkedSurfaceElement["box"]): LinkedSurfaceElement => ({ globalId, name: globalId, ifcClass: "IFCBUILDINGELEMENTPROXY", kind: "other", box });

const duct = (points: readonly { x: number; y: number }[]): ModelState => run(START, {
  type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "duct", size: { shape: "rect", width: 400, height: 300 }, elevationMm: 1500,
  system: { id: "sa", kind: "supply_air", name: "Supply Air 1" }, points,
});
const segmentWhere = (model: ModelState, is: (el: RunSegment) => boolean): RunSegment => {
  const found = Object.values(model.elements).find((el): el is RunSegment => el.kind === "run_segment" && is(el));
  if (!found) throw new Error("No such run");
  return found;
};

it("leaves out the parts a conversion used up, though the link doesn't list the whole they made", () => {
  const routed = duct([{ x: 0, y: 0 }, { x: 3000, y: 0 }]);
  const model = from(routed, segmentWhere(routed, () => true).id, { ifcGlobalId: "whole", ifcPartGlobalIds: ["part-1", "part-2"] });
  const parts = [piece("part-1", [0, -200, 1350, 1500, 200, 1650]), piece("part-2", [1500, -200, 1350, 3000, 200, 1650])];
  const other = piece("not-used", [4000, -1000, 0, 5000, 1000, 900]);
  expect(picture(model, linkOf("link-1", [...parts, other]))).toEqual(picture(model, linkOf("link-1", [other])));
  expect(picture(model, linkOf("other", [...parts, other]))).not.toEqual(picture(model, linkOf("other", [other])));
});

it("keeps the linked copy of a run whose fittings use up its whole length", () => {
  const routed = duct([{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 3000 }, { x: 6000, y: 3000 }]);
  const middle = segmentWhere(routed, (el) => el.start.x === el.end.x);
  const { cutStart, cutEnd } = straightPiece(routed.elements, middle);
  expect(Math.min(cutStart, cutEnd)).toBeGreaterThan(0);
  // As a file can hold it, shorter than its two elbows: routing here refuses to draw that.
  const short: RunSegment = { ...middle, end: { ...middle.end, y: middle.start.y + cutStart + cutEnd - 10 }, provenance: { ifcGlobalId: "duct", ifcReferenceId: "link-1", source: "v1" } };
  const model: ModelState = { ...routed, elements: { ...routed.elements, [short.id]: short } };
  expect(straightPiece(model.elements, short).lengthMm).toBeLessThan(0);
  // Its centreline is no line on paper in a 3D view: ours prints as if the run weren't there.
  const { [short.id]: _run, ...rest } = model.elements;
  expect(picture(model)).toEqual(picture({ ...model, elements: rest }));
  const copy = piece("duct", [2800, 0, 1350, 3200, 1500, 1650]);
  expect(picture(model, linkOf("link-1", [copy]))).toEqual(picture(model, linkOf("other", [copy])));
  expect(picture(model, linkOf("link-1", [copy]))).not.toEqual(picture(model));
});

it("never takes the record of an import for a converted object", () => {
  const record = ifcImportRecord({
    main: START, landed: START, referenceId: "link-1", sourceKey: "k", planned: [],
    source: {
      id: "v1", label: "Made up", disciplines: ["architecture"], storeys: [{ sourceId: "storey", name: "Level 1", elevationMm: 0 }], products: [], groups: [], unreadable: [],
      file: { digest: `sha384:${"0".repeat(96)}`, schema: "IFC4" },
    },
  });
  if (!record) throw new Error("No record");
  // It names the link, its version and the storey's GlobalId.
  expect(ifcImportOf(record)).toMatchObject({ provenance: { ifcReferenceId: "link-1", source: "v1" }, storeys: { storey: "lvl-1" } });
  const model: ModelState = { ...START, elements: { ...START.elements, [record.id]: record } };
  expect(replacedGlobalIds(model, () => true).size).toBe(0);
  const link = linkOf("link-1", [piece("storey", [2000, -500, 0, 3000, 500, 900])]);
  expect(picture(model, link)).toEqual(picture(START, link));
  expect(picture(model, link)).not.toEqual(picture(model));
});
