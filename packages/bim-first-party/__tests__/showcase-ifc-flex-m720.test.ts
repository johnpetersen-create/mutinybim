/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase M-720 (#2332): a flex duct from an IFC file, written with its centreline as an Axis beside its tube, lands as
 * an editable flex run joined to the rigid duct it leaves. A flex with no axis, or one the axis contradicts, stays
 * linked with the reason. Shown only on M-720, far east and clear of every other sheet; the sheet is drawn from the
 * model each time.
 */
import {
  buildSheetSceneFor, flexPoints, planCommit, planIfcImport, portInfo, sceneToSvg, sheetProof, validateModel, withUpgradePolicy,
  type Changeset, type Command, type ImportProduct, type ModelState, type RunSegment,
} from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
  IFC_FLEX_DUCT_ID, IFC_FLEX_GLOBAL_ID, IFC_FLEX_ID, IFC_FLEX_IDS, IFC_FLEX_ORIGIN, IFC_FLEX_SHOWCASE_GROUP, IFC_FLEX_SHOWCASE_SHEET, IFC_MESH_FLEX_DUCT_ID, IFC_MESH_FLEX_GLOBAL_ID, IFC_MESH_FLEX_ID,
  ifcFlexAxis, ifcFlexSource, ifcMeshFlexLine,
} from "../src/seed/showcase-ifc-flex";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-m720");
}, 300_000);

const demoIds = new Set(IFC_FLEX_IDS);
const { x: X0, y: Y0 } = IFC_FLEX_ORIGIN;
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, IFC_FLEX_SHOWCASE_SHEET, { projectName: "Showcase" }));
const actor = { id: "m720-test", name: "Flex round trip test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `m720-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

it("lands the flex as an editable flex run on the file's axis, joined both ways to the duct", () => {
  const flex = model.elements[IFC_FLEX_ID] as RunSegment | undefined;
  expect(flex).toMatchObject({ kind: "run_segment", domain: "duct", size: { shape: "round", diameter: 203.2 }, provenance: { ifcGlobalId: IFC_FLEX_GLOBAL_ID } });
  const axis = ifcFlexAxis();
  const points = flexPoints(flex!);
  expect(points).toHaveLength(axis.length);
  points.forEach((p, i) => {
    expect(p.x).toBeCloseTo(axis[i]!.x, 5);
    expect(p.y).toBeCloseTo(axis[i]!.y, 5);
    expect(p.z).toBeCloseTo(axis[i]!.z, 5);
  });
  expect(flex!.links.start).toEqual({ elementId: IFC_FLEX_DUCT_ID, port: "end" });
  expect(portInfo(model.elements, flex!.links.start!)?.link).toEqual({ elementId: IFC_FLEX_ID, port: "start" });
  expect(flex!.links.end).toBeUndefined();
});

it("lands the flex a file draws only as a tube, on the line its wall proves, joined to its duct", () => {
  const flex = model.elements[IFC_MESH_FLEX_ID] as RunSegment | undefined;
  expect(flex).toMatchObject({ kind: "run_segment", domain: "duct", size: { shape: "round", diameter: 203.2 }, provenance: { ifcGlobalId: IFC_MESH_FLEX_GLOBAL_ID } });
  const line = ifcMeshFlexLine();
  const points = flexPoints(flex!);
  expect(points).toHaveLength(line.length);
  points.forEach((p, i) => expect(Math.hypot(p.x - line[i]!.x, p.y - line[i]!.y, p.z - line[i]!.z)).toBeLessThan(1e-3));
  expect(flex!.links).toEqual({ start: { elementId: IFC_MESH_FLEX_DUCT_ID, port: "end" } });
  expect(portInfo(model.elements, flex!.links.start!)?.link).toEqual({ elementId: IFC_MESH_FLEX_ID, port: "start" });
});

it("lets only the flex whose line is proven lean on its duct where the file gives no direction", () => {
  const source = ifcFlexSource();
  const products = source.products.map((p) => ({ ...p, ports: p.ports.map((q) => ({ ...q, direction: null })) }));
  const plan = planIfcImport({ ...source, products }, { model, referenceId: "m720-lean", sourceKey: "m720-lean" });
  const links = (gid: string) => {
    const run = plan.records.find((r) => r.kind === "run_segment" && r.provenance?.ifcGlobalId === gid) as RunSegment;
    return Object.keys(run.links);
  };
  expect(links(IFC_MESH_FLEX_GLOBAL_ID)).toEqual(["start"]);
  // Read from its Axis: held to half a degree, as before.
  expect(links(IFC_FLEX_GLOBAL_ID)).toEqual([]);
});

it("leaves that flex linked when nothing calls it flexible, or its wall is not one tube", () => {
  const source = ifcFlexSource();
  const reasons = (patch: (p: ImportProduct) => ImportProduct) => {
    const file = { ...source, products: source.products.map((p) => (p.sourceId === IFC_MESH_FLEX_GLOBAL_ID ? patch(p) : p)) };
    const plan = planIfcImport(file, { model, referenceId: "m720-mesh", sourceKey: "m720-mesh" });
    expect(plan.records.some((r) => r.kind === "run_segment" && r.provenance?.ifcGlobalId === IFC_MESH_FLEX_GLOBAL_ID)).toBe(false);
    return plan.report.classes.flatMap((c) => c.linked.map((r) => r.reason)).join("\n");
  };
  expect(reasons((p) => ({ ...p, calledFlexible: undefined }))).toMatch(/its shape is a mesh/);
  const dented = (p: ImportProduct) => (p.geometry.meshes ?? []).map((m) => ({ ...m, positionsMm: Array.from(m.positionsMm, (v, i) => (i === 3 * 24 * 4 + 1 ? v + 5 : v)) }));
  expect(reasons((p) => ({ ...p, geometry: { ...p.geometry, meshes: dented(p) } }))).toMatch(/not a smooth round tube of one size/);
});

it("leaves the flex linked, with the reason, when its axis is missing or contradicts the tube or its connection points", () => {
  const source = ifcFlexSource();
  const changed = (patch: (p: ImportProduct) => ImportProduct) => ({
    ...source, products: source.products.map((p) => p.sourceId === IFC_FLEX_GLOBAL_ID ? patch(p) : p),
  });
  const axis = ifcFlexAxis();
  const cases: ReadonlyArray<readonly [ReturnType<typeof changed>, RegExp]> = [
    [changed((p) => ({ ...p, geometry: { ...p.geometry, meshes: undefined } })), /does not match the tube/],
    [changed((p) => ({ ...p, geometry: { ...p.geometry, axis: axis.map((q, i) => i === Math.floor(axis.length / 2) ? { ...q, y: 470600 } : q) } })), /does not match the tube/],
    [changed((p) => ({ ...p, geometry: { ...p.geometry, axis: undefined } })), /no readable three-dimensional axis/],
    [changed((p) => ({ ...p, geometry: { ...p.geometry, axis: axis.map((q, i) => (i === 3 ? { ...q, z: q.z + 900 } : q)) } })), /axis leaves the body bounds/],
    [changed((p) => ({ ...p, geometry: { ...p.geometry, axis: [{ ...axis[0]!, x: axis[0]!.x - 50 }, ...axis.slice(1)] } })), /axis does not meet the two port centres/],
    [changed((p) => ({ ...p, ports: p.ports.map((q, i) => (i === 1 ? { ...q, size: { shape: "round", diameter: 152.4 } } : q)) })), /flex ports do not say the same round size/],
    [changed((p) => ({ ...p, ports: p.ports.slice(0, 1) })), /needs two placed ports/],
  ];
  for (const [file, reason] of cases) {
    const plan = planIfcImport(file, { model, referenceId: "m720-contradicted", sourceKey: "m720-contradicted" });
    expect(plan.records.some((r) => r.kind === "run_segment" && r.provenance?.ifcGlobalId === IFC_FLEX_GLOBAL_ID)).toBe(false);
    expect(plan.report.classes.flatMap((c) => c.linked.map((r) => r.reason)).join("\n")).toMatch(reason);
  }
});

it("puts M-720 in the sheet list once, with its views showing only the demo", () => {
  expect(model.elements[IFC_FLEX_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "M-720" });
  expect(sheetProof(model, IFC_FLEX_SHOWCASE_SHEET).findings).toEqual([]);
  expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "M-720")).toHaveLength(1);
  expect(model.elements[IFC_FLEX_SHOWCASE_GROUP]).toMatchObject({ kind: "organization", entry: { type: "group", defaultVisibility: "hide" } });
  expect(Object.values(model.elements).filter((e) => Reflect.get(e, "groupId") === IFC_FLEX_SHOWCASE_GROUP).map((e) => e.id).sort()).toEqual([...demoIds].sort());
});

it("draws from the model each time: moving the duct and flex changes the print and undo restores it exactly", () => {
  const before = print(model);
  const { model: moved, changeset } = commit(model, { type: "move_elements", ids: [...demoIds], delta: { x: 300, y: 200 } } as Command);
  expect(print(moved)).not.toBe(before);
  const { model: restored } = commit(moved, { type: "undo", revision: changeset.revision }, [changeset]);
  expect(print(restored)).toBe(before);
});

it("keeps clear of the rest of the Showcase", () => {
  const near = (p: { x: number; y: number }) => p.x > X0 - 3_000 && p.x < X0 + 8_000 && p.y > Y0 - 4_000 && p.y < Y0 + 4_000;
  const others = Object.values(model.elements).filter((el) => {
    if (demoIds.has(el.id)) return false;
    const r = el as { position?: { x: number; y: number }; outline?: readonly { x: number; y: number }[]; start?: { x: number; y: number }; end?: { x: number; y: number } };
    return [r.position, r.start, r.end, ...(r.outline ?? [])].some((p) => p && typeof p.x === "number" && near(p));
  });
  expect(others.map((el) => el.id)).toEqual([]);
});

it("leaves the model valid", () => {
  expect(validateModel(model).filter((i) => i.elementIds?.some((id) => demoIds.has(id) || id.includes("m720")))).toEqual([]);
});
