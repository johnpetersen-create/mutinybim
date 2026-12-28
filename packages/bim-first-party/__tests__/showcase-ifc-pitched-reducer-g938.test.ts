/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase G-938 (#2332): a 100 PVC drain from an IFC file falls 1/4" per ft into a manhole's level inlet through a
 * straight reducer laid along the drain. The import keeps the reducer's pitch because both of its connection points
 * confirm the drain's axis, so it lands as a native transition joined to the manhole and the drain. Shown only on
 * G-938, far east and clear of every other sheet; the sheet is drawn from the model each time.
 */
import {
  buildSheetSceneFor, partTravelContact, planCommit, planIfcImport, portInfo, sceneToSvg, sectionProjector, sheetProof, validateModel, withUpgradePolicy,
  type Changeset, type Command, type ImportPort, type ModelState, type RunFitting, type RunSegment,
} from "@permitzip/bim-kernel";
import { copyOfShowcase } from "../src/seed";
import {
  IFC_PITCHED_REDUCER_DRAIN_ID, IFC_PITCHED_REDUCER_ID, IFC_PITCHED_REDUCER_IDS, IFC_PITCHED_REDUCER_MANHOLE_ID, IFC_PITCHED_REDUCER_ORIGIN,
  IFC_PITCHED_REDUCER_SHOWCASE_GROUP, IFC_PITCHED_REDUCER_SHOWCASE_SHEET, ifcPitchedReducerSource,
} from "../src/seed/showcase-ifc-pitched-reducer";

let model: ModelState;
beforeAll(() => {
  model = copyOfShowcase("showcase-g938");
}, 300_000);

const demoIds = new Set(IFC_PITCHED_REDUCER_IDS);
const { x: X0, y: Y0 } = IFC_PITCHED_REDUCER_ORIGIN;
const FALL = 0.25 / 12;
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, IFC_PITCHED_REDUCER_SHOWCASE_SHEET, { projectName: "Showcase" }));
const actor = { id: "g938-test", name: "Pitched reducer test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `g938-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

it("lands the reducer as a native transition along the drain's fall, joined to the manhole and the drain", () => {
  const reducer = model.elements[IFC_PITCHED_REDUCER_ID] as RunFitting | undefined;
  expect(reducer).toMatchObject({ kind: "run_fitting", fittingType: "transition", family: "dwv.reducer", params: { takeout_mm: 120 } });
  const [toManhole, toDrain] = reducer!.ports;
  expect(toManhole?.link?.elementId).toBe(IFC_PITCHED_REDUCER_MANHOLE_ID);
  expect(toDrain?.link?.elementId).toBe(IFC_PITCHED_REDUCER_DRAIN_ID);
  expect(toManhole?.position).toEqual({ x: X0 + 600, y: Y0, z: -940 });
  // Both openings point along the drain's 1/4" per ft fall, not along the manhole's level inlet.
  expect(-toManhole!.direction.z / -toManhole!.direction.x).toBeCloseTo(FALL, 5);
  expect(toDrain!.direction.z / toDrain!.direction.x).toBeCloseTo(FALL, 5);
  for (const port of reducer!.ports) expect(portInfo(model.elements, port.link!)?.link).toEqual({ elementId: reducer!.id, port: port.id });
  const drain = model.elements[IFC_PITCHED_REDUCER_DRAIN_ID] as RunSegment;
  expect(drain.links.end?.elementId).toBe(reducer!.id);
});

it("leaves the reducer linked as a turn when a fitting point contradicts the drain's axis", () => {
  const source = ifcPitchedReducerSource();
  const reducerSource = IFC_PITCHED_REDUCER_ID.split(".").pop();
  const changed = (patch: (p: ImportPort, i: number) => ImportPort) => ({
    ...source, products: source.products.map((p) => p.sourceId === reducerSource ? { ...p, ports: p.ports.map(patch) } : p),
  });
  for (const file of [
    changed((p, i) => (i === 0 ? { ...p, direction: null } : p)),
    changed((p, i) => (i === 1 ? { ...p, direction: { x: 0, y: 1, z: 0 } } : p)),
  ]) {
    const plan = planIfcImport(file, { model, referenceId: "g938-contradicted", sourceKey: "g938" });
    expect(plan.records.some((r) => r.kind === "run_fitting")).toBe(false);
    expect(plan.report.classes.flatMap((c) => c.linked.map((r) => r.reason))).toContain("it is written as a transition, but the runs it joins turn there");
  }
});

it("keeps the drain and manhole inside the elevation in the section's own coordinates", () => {
  const view = model.elements["view-g938-ifc-pitched-reducer-elev"];
  const drain = model.elements[IFC_PITCHED_REDUCER_DRAIN_ID];
  if (view?.kind !== "view" || !view.props?.section || drain?.kind !== "run_segment") throw new Error("Missing G-938 elevation or pipe");
  const { start, end, direction, depthMm } = view.props.section;
  const projector = sectionProjector(start, end, direction, depthMm);
  for (const p of [drain.start, drain.end, { x: X0 - 600, y: Y0, z: -940 }]) {
    const { u, v } = projector.project(p);
    expect(u).toBeGreaterThan(view.cropMin.x);
    expect(u).toBeLessThan(view.cropMax.x);
    expect(v).toBeGreaterThan(view.cropMin.y);
    expect(v).toBeLessThan(view.cropMax.y);
  }
});

it("puts G-938 in the sheet list once, with its views showing only the demo", () => {
  expect(model.elements[IFC_PITCHED_REDUCER_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-938" });
  expect(sheetProof(model, IFC_PITCHED_REDUCER_SHOWCASE_SHEET).findings).toEqual([]);
  expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-938")).toHaveLength(1);
  expect(model.elements[IFC_PITCHED_REDUCER_SHOWCASE_GROUP]).toMatchObject({ kind: "organization", entry: { type: "group", defaultVisibility: "hide" } });
  expect(Object.values(model.elements).filter((e) => Reflect.get(e, "groupId") === IFC_PITCHED_REDUCER_SHOWCASE_GROUP).map((e) => e.id).sort()).toEqual([...demoIds].sort());
});

it("draws from the model each time: moving the demo changes the print and undo restores it exactly", () => {
  const before = print(model);
  const { model: moved, changeset } = commit(model, { type: "move_elements", ids: [...demoIds], delta: { x: 400, y: 0 } } as Command);
  expect(print(moved)).not.toBe(before);
  const { model: restored } = commit(moved, { type: "undo", revision: changeset.revision }, [changeset]);
  expect(print(restored)).toBe(before);
});

it("rules out the distant point reducer for travel but retains uncertainty near it", () => {
  const door = model.elements["showcase-hinge-door"];
  const reducer = model.elements[IFC_PITCHED_REDUCER_ID];
  if (door?.kind !== "part" || reducer?.kind !== "run_fitting") throw new Error("Missing travel fixture");
  const type = model.elements[door.typeId];
  const sweep = type?.kind === "part_type" && type.definition.positions?.find(p => p.id === "swing")?.sweep;
  if (!sweep) throw new Error("Missing door swing");
  expect(partTravelContact(model, door, sweep, 1)).toMatchObject({ kind: "contact-bracket", obstacleId: "showcase-hinge-stop" });
  // Files without a declared make still land as point transitions.
  const point = { ...reducer };
  Reflect.deleteProperty(point, "family");
  Reflect.deleteProperty(point, "params");
  const distant = { ...model, elements: { ...model.elements, [point.id]: point } };
  expect(partTravelContact(distant, door, sweep, 1)).toMatchObject({ kind: "contact-bracket", obstacleId: "showcase-hinge-stop" });
  const position = { ...door.position, z: door.offsetMm + 300 };
  const nearby = { ...point, position, levelId: door.levelId, ports: reducer.ports.map(port => ({ ...port, position })) };
  const moved = { ...model, elements: { ...model.elements, [reducer.id]: nearby } };
  expect(partTravelContact(moved, door, sweep, 1)).toMatchObject({ kind: "not-checked", reason: expect.stringContaining(reducer.id) });
});

it("keeps clear of the rest of the Showcase", () => {
  const near = (p: { x: number; y: number }) => p.x > X0 - 3_000 && p.x < X0 + 9_000 && p.y > Y0 - 4_000 && p.y < Y0 + 4_000;
  const others = Object.values(model.elements).filter((el) => {
    if (demoIds.has(el.id)) return false;
    const r = el as { position?: { x: number; y: number }; outline?: readonly { x: number; y: number }[]; start?: { x: number; y: number }; end?: { x: number; y: number } };
    return [r.position, r.start, r.end, ...(r.outline ?? [])].some((p) => p && typeof p.x === "number" && near(p));
  });
  expect(others.map((el) => el.id)).toEqual([]);
});

it("leaves the model valid", () => {
  expect(validateModel(model).filter((i) => i.elementIds?.some((id) => demoIds.has(id) || id.includes("g938")))).toEqual([]);
});
