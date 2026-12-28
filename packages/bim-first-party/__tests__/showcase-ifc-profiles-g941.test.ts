/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase G-941 (#2332): a data cable tray and a busway envelope from an IFC4.3 file come back as native profile
 * runs. Each straight lands with its full axis to its bend's corner and its exact section, each bend at its corner,
 * and both paths review as continuous. Shown only on G-941, far east and clear of every other sheet; the sheet is
 * drawn from the model each time.
 */
import {
  buildSheetSceneFor, planCommit, planIfcImport, reviewRouteSelection, sceneToSvg, sheetProof, validateModel, withUpgradePolicy,
  type Changeset, type Command, type ImportSource, type ModelState, type RunFitting, type RunSegment,
} from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
  IFC_PROFILES_BUSWAY_IDS, IFC_PROFILES_BUSWAY_SYSTEM_ID, IFC_PROFILES_IDS, IFC_PROFILES_ORIGIN, IFC_PROFILES_SHOWCASE_GROUP,
  IFC_PROFILES_SHOWCASE_SHEET, IFC_PROFILES_TRAY_IDS, IFC_PROFILES_TRAY_SYSTEM_ID, ifcProfilesSource,
} from "../src/seed/showcase-ifc-profiles";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-g941");
}, 300_000);

const demoIds = new Set(IFC_PROFILES_IDS);
const { x: X0, y: Y0 } = IFC_PROFILES_ORIGIN;
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, IFC_PROFILES_SHOWCASE_SHEET, { projectName: "Showcase" }));
const actor = { id: "g941-test", name: "Profile import test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `g941-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};
const plan = (source: ImportSource, key: string) => planIfcImport(source, { model, referenceId: key, sourceKey: key });
const withProduct = (globalId: string, patch: (p: ImportSource["products"][number]) => ImportSource["products"][number]): ImportSource => {
  const source = ifcProfilesSource();
  return { ...source, products: source.products.map((p) => (p.sourceId === globalId ? patch(p) : p)) };
};
const globalId = (elementId: string) => elementId.split(".").pop()!;

it("lands both paths as native profile runs with their full axes, exact sections and bends at their corners", () => {
  for (const [ids, systemId, systemKind, y, size] of [
    [IFC_PROFILES_TRAY_IDS, IFC_PROFILES_TRAY_SYSTEM_ID, "electrical.data_tray", 0, { shape: "rect", width: 450, height: 100, openWallMm: 2 }],
    [IFC_PROFILES_BUSWAY_IDS, IFC_PROFILES_BUSWAY_SYSTEM_ID, "electrical.busway_path", 1500, { shape: "rect", width: 200, height: 120 }],
  ] as const) {
    expect(model.elements[systemId]).toMatchObject({ kind: "mep_system", domain: "profile", systemKind });
    const [a, b, bend] = ids.map((elementId) => model.elements[elementId]) as [RunSegment, RunSegment, RunFitting];
    expect(a).toMatchObject({ kind: "run_segment", domain: "profile", systemId, size, start: { x: X0, y: Y0 + y, z: 3000 }, end: { x: X0 + 6000, y: Y0 + y, z: 3000 } });
    expect(b).toMatchObject({ kind: "run_segment", domain: "profile", systemId, size, start: { x: X0 + 6000, y: Y0 + y, z: 3000 }, end: { x: X0 + 6000, y: Y0 + y + 3000, z: 3000 } });
    expect(bend).toMatchObject({ kind: "run_fitting", domain: "profile", systemId, angleDeg: 90, position: { x: X0 + 6000, y: Y0 + y, z: 3000 } });
    expect(a.links.end?.elementId).toBe(bend.id);
    expect(b.links.start?.elementId).toBe(bend.id);
    const review = reviewRouteSelection(model, { system: systemId, members: [...ids],
      expectedOpen: [{ elementId: a.id, port: "start" }, { elementId: b.id, port: "end" }] });
    expect(review).toMatchObject({ standing: "continuous_selection", issues: [] });
  }
});

it("leaves the connected path linked when a face, the service or the busway class contradicts the file", () => {
  const trayA = globalId(IFC_PROFILES_TRAY_IDS[0]);
  const buswayA = globalId(IFC_PROFILES_BUSWAY_IDS[0]);
  const linked = (source: ImportSource, key: string) => {
    const result = plan(source, key);
    return { runs: result.records.filter((r) => r.kind === "run_segment" || r.kind === "run_fitting").map((r) => r.id), report: result.report };
  };
  // A straight's end face a millimetre off its bend's face: the tray path stays linked, the busway still lands.
  const moved = linked(withProduct(trayA, (p) => ({ ...p, ports: p.ports.map((q, i) => (i === 1 && q.position ? { ...q, position: { ...q.position, x: q.position.x - 1 } } : q)) })), "g941-face");
  expect(moved.runs.some((r) => r.includes("TrAy"))).toBe(false);
  expect(moved.runs.filter((r) => r.includes("BuSwAy"))).toHaveLength(3);
  // A busway straight written as a conductor: the busway path stays linked, the tray still lands.
  const conductor = linked(withProduct(buswayA, (p) => ({ ...p, predefinedType: "CONDUCTORSEGMENT" })), "g941-conductor");
  expect(conductor.runs.some((r) => r.includes("BuSwAy"))).toBe(false);
  expect(conductor.runs.filter((r) => r.includes("TrAy"))).toHaveLength(3);
  // A second system on the bend must prevent both adjacent straights extending to its corner.
  const bend = globalId(IFC_PROFILES_TRAY_IDS[2]);
  const extra = withProduct(bend, (p) => ({ ...p, groupIds: [...p.groupIds, "other-system"] }));
  const conflict = linked({ ...extra, groups: [...extra.groups, { ...extra.groups[0]!, sourceId: "other-system",
    entity: "IfcSystem", memberIds: [bend] }] }, "g941-extra-system");
  expect(conflict.runs.some((r) => r.includes("TrAy"))).toBe(false);
  expect(conflict.runs.filter((r) => r.includes("BuSwAy"))).toHaveLength(3);
  const labels = linked(withProduct(trayA, (p) => ({ ...p, conflictingSystemLabels: true })), "g941-labels");
  expect(labels.runs.some((r) => r.includes("TrAy"))).toBe(false);
  const duplicate = linked(withProduct(bend, (p) => ({ ...p, groupIds: [...p.groupIds, ...p.groupIds] })), "g941-duplicate");
  expect(duplicate.runs.filter((r) => r.includes("TrAy"))).toHaveLength(3);
  // A generic data group, its kind unsaid, is not enough to call the tray a profile.
  const source = ifcProfilesSource();
  const generic = linked({ ...source, groups: source.groups.map((g) => (g.stated?.systemKind === "electrical.data_tray" ? { ...g, stated: { systemKind: "data", classId: null } } : g)) }, "g941-generic");
  expect(generic.runs.some((r) => r.includes("TrAy"))).toBe(false);
  expect(generic.report.classes.flatMap((c) => c.linked.map((l) => l.reason))).toContain("its profile, exact service, and two faces do not match a supported route");
});

it("puts G-941 in the sheet list once, with its view showing only the demo", () => {
  expect(model.elements[IFC_PROFILES_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-941" });
  expect(sheetProof(model, IFC_PROFILES_SHOWCASE_SHEET).findings).toEqual([]);
  expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-941")).toHaveLength(1);
  expect(model.elements[IFC_PROFILES_SHOWCASE_GROUP]).toMatchObject({ kind: "organization", entry: { type: "group", defaultVisibility: "hide" } });
  expect(Object.values(model.elements).filter((e) => Reflect.get(e, "groupId") === IFC_PROFILES_SHOWCASE_GROUP).map((e) => e.id).sort()).toEqual([...demoIds].sort());
});

it("draws from the model each time: moving the demo changes the print and undo restores it exactly", () => {
  const before = print(model);
  const { model: moved, changeset } = commit(model, { type: "move_elements", ids: [...demoIds], delta: { x: 400, y: 0 } } as Command);
  expect(print(moved)).not.toBe(before);
  const { model: restored } = commit(moved, { type: "undo", revision: changeset.revision }, [changeset]);
  expect(print(restored)).toBe(before);
});

it("keeps clear of the rest of the Showcase", () => {
  const near = (p: { x: number; y: number }) => p.x > X0 - 3_000 && p.x < X0 + 9_000 && p.y > Y0 - 3_000 && p.y < Y0 + 7_000;
  const others = Object.values(model.elements).filter((el) => {
    if (demoIds.has(el.id)) return false;
    const r = el as { position?: { x: number; y: number }; outline?: readonly { x: number; y: number }[]; start?: { x: number; y: number }; end?: { x: number; y: number } };
    return [r.position, r.start, r.end, ...(r.outline ?? [])].some((p) => p && typeof p.x === "number" && near(p));
  });
  expect(others.map((el) => el.id)).toEqual([]);
});

it("leaves the model valid", () => {
  expect(validateModel(model).filter((i) => i.elementIds?.some((id) => demoIds.has(id) || id.includes("g941")))).toEqual([]);
});
