/** @jest-environment node */
import { measure } from "@permitzip/bim-units";
import {
  buildSheetSceneFor, evaluateScheduleV2, executeCommand, fieldProviderRegistry, libraryRowsOf, resolveGeometry, sceneToSvg, sheetProof, withUpgradePolicy,
  type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { buildRowSet, validateScheduleDefinition } from "@permitzip/bim-kernel/schedules";
import { acousticPanel, ADDON_UI, treatmentTakeoff, TREATMENT_SCHEDULE, type AcousticReport } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel } from "../src/seed";

const model = createShowcaseDemoModel("showcase-acoustics");
const ids = ["W01", "W02", "W03", "W04", "W05", "C01", "C02"].map((mark) => "ac-201-" + mark);
const first = "ac-201-W01";
const stock = (m: ModelState) => treatmentTakeoff(m.elements, ids);
const sheet = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, "sheet-a107", { projectName: "Showcase" }));
function edit(command: Command, m = model) {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}
function body(m: ModelState, id: string) {
  const part = m.elements[id];
  if (part?.kind !== "part") throw new Error(id);
  const type = m.elements[part.typeId];
  if (type?.kind !== "part_type") throw new Error(part.typeId);
  return resolveGeometry(type.definition, part.values)[0];
}

it("offers a native Architecture template in New schedule and lists only treatment panels", () => {
  const key = "acoustic_treatment";
  const item = libraryRowsOf().find((g) => g.packId === "architecture")?.rows
    .find((r) => r.section === "scheduleTemplates" && r.item.key === key)?.item;
  expect(item).toMatchObject({ name: TREATMENT_SCHEDULE.name, definition: TREATMENT_SCHEDULE });
  expect(ADDON_UI.scheduleTemplates).toContainEqual({ key, name: TREATMENT_SCHEDULE.name });
  const ctx = { viewId: "view-acoustic-treatment", revision: model.revision, registry: fieldProviderRegistry() };
  expect(validateScheduleDefinition(model, TREATMENT_SCHEDULE, ctx)).toEqual([]);
  const result = evaluateScheduleV2(buildRowSet(model, TREATMENT_SCHEDULE, ctx), TREATMENT_SCHEDULE);
  expect(result.elementIds.flat().sort()).toEqual([...ids].sort());
});

it("prints the treatment marks on A-107 without crowding other plans", () => {
  const page = sheet(model);
  for (const id of ids) expect(page).toContain(">" + id.slice("ac-201-".length) + "</text>");
  for (const sheetId of ["sheet-a102", "sheet-e101", "sheet-p102"]) {
    const findings = sheetProof(model, sheetId, { labelsOnly: true }).findings;
    expect(findings.filter((f) => f.kind === "collision" && f.ids.some((id) => ids.includes(id)))).toEqual([]);
  }
});

it("changes one mounted face and the printed schedule, preserving the shell, stock, neighbour and prior packet", () => {
  const before = stock(model);
  const page = sheet(model);
  expect(page.match(/Assumed/g)).toHaveLength(2);
  expect(before.faceArea).toEqual(measure("area", 5.04, "m2"));
  expect(body(model, first)).toMatchObject({ center: [0, 50, 600], size: [600, 50, 1200] });
  const moved = edit({ type: "set_parameters", id: first, scope: "instance", values: { ac_gap: 75 } });
  expect(body(moved, first)).toMatchObject({ center: [0, 100, 600] });
  expect(moved.elements["w-l2-wet"]).toEqual(model.elements["w-l2-wet"]);
  expect(stock(moved).cuts).toEqual(before.cuts);
  expect(stock(moved).rows[0]).toMatchObject({ basis: "Not proven / no match", bands: null, mountId: "w-l2-wet" });
  expect(stock(moved).rows.slice(1)).toEqual(before.rows.slice(1));
  expect(sheet(moved).match(/Assumed/g)).toHaveLength(1);
  expect(sheet(model)).toBe(page);
  expect(stock(JSON.parse(JSON.stringify(moved)))).toEqual(stock(moved));
  expect(stock(edit({ type: "set_parameters", id: first, scope: "instance", values: { ac_gap: 25 } }, moved))).toEqual(before);
});

it("changes the BOM in place and retains the selected wall and backing", () => {
  const changed = edit({ type: "set_part_type", partIds: ["ac-201-W02"], typeId: "demo.ac.fabric" });
  expect(stock(changed).rows[1]).toMatchObject({ id: "ac-201-W02", mark: "W02", mountId: "w-l2-wet", backing: "Board", gapMm: 25, basis: "Assumed" });
  expect(stock(changed).cuts.map((c) => c.count)).toEqual([4, 1, 2]);
  expect(treatmentTakeoff(changed.elements, [...ids, first]).faceArea).toEqual(measure("area", 5.04, "m2"));
  expect(() => treatmentTakeoff(changed.elements, ["missing"])).toThrow("missing");
  expect(() => treatmentTakeoff(changed.elements, ["tbl-conf-l2"])).toThrow("tbl-conf-l2");
});

it("hangs a cloud below the plane and refuses an incompatible wall type", () => {
  expect(body(model, "ac-201-C01")).toMatchObject({ center: [0, 0, -105], size: [600, 1200, 50] });
  const changed = edit({ type: "set_part_type", partIds: ["ac-201-C01"], typeId: "demo.ac.fabric" });
  expect(stock(changed).rows[5]).toMatchObject({ basis: "Not proven / mount", bands: null });
});

const lab: AcousticReport = {
  source: "Synthetic lab", revision: "A", basis: "lab", product: "Fabric 50", role: "absorber", mount: "wall",
  thicknessMm: 50, gapMm: 25, backing: "Board", bands: [0, 0.3, 0.5, 0.8, 1.01, 1],
};
function withSources(reports: AcousticReport[]) {
  return edit({ type: "set_parameters", scope: "type", id: first, values: { ac_reports: JSON.stringify(reports) } });
}
it("retains both conflicting reports, never fills a missing band or clips a reported coefficient", () => {
  expect(stock(withSources([lab])).rows[0]).toMatchObject({ basis: "Source match", bands: lab.bands });
  const other: AcousticReport = { ...lab, source: "Synthetic catalog", basis: "catalog", bands: [0, 0.3, 0.6, 0.8, 1.01, 1] };
  for (const reports of [[lab, other], [other, lab]]) {
    expect(stock(withSources(reports)).rows[0]).toMatchObject({ basis: "Not proven / conflict", bands: null, reports });
  }
  expect(stock(withSources([{ ...lab, bands: [0, 0.3, null, 0.8, 1.01, 1] }])).rows[0]).toMatchObject({ basis: "Not proven / bands", bands: null });
  expect(stock(withSources([lab, { ...other, gapMm: 75 }])).rows[0]?.bands).toEqual(lab.bands);
  const panel = { product: "Liner", role: "absorber", mount: "wall", width: measure("length", 2, "ft"),
    length: measure("length", 4, "ft"), thickness: measure("length", 50, "mm") } as const;
  expect(acousticPanel(panel).typeValues).toMatchObject({ ac_width: 609.6, ac_length: 1219.2 });
  expect(() => acousticPanel({ ...panel, width: measure("area", 2, "m2") })).toThrow();
});

it("keeps a missing gap distinct from an explicit flush mount, and rechecks backing and type edits", () => {
  const flush = withSources([{ ...lab, gapMm: 0 }]);
  const update = (gap: number | null) => stock(edit({ type: "set_parameters", id: first, scope: "instance", values: { ac_gap: gap } }, flush)).rows[0];
  expect(update(null)).toMatchObject({ gapMm: null, bands: null, basis: "Not proven / inputs" });
  expect(update(0)?.bands).toEqual(lab.bands);
  const changes: Command[] = [
    { type: "set_parameters", scope: "instance", id: first, values: { ac_backing: "Masonry" } },
    { type: "set_parameters", scope: "type", id: first, values: { ac_thickness: 60 } },
    { type: "set_parameters", scope: "type", id: first, values: { ac_reports: "{" } },
    { type: "set_parameters", scope: "instance", id: first, mount: "turned_over" },
  ];
  for (const command of changes) {
    expect(stock(edit(command)).rows[0]?.bands).toBeNull();
  }
});

it("withholds a wall panel's bands when it is rotated in place away from its host face", () => {
  const before = withSources([lab]);
  const rotated = edit({ type: "rotate_elements", ids: [first], angleDeg: 90 }, before);
  expect(stock(before).rows[0]?.basis).toBe("Source match");
  expect(rotated.elements[first]).toMatchObject({ host: { kind: "wall_face" } });
  expect(stock(rotated).rows[0]).toMatchObject({ basis: "Not proven / mount", bands: null });
  expect(stock(rotated).cuts).toEqual(stock(before).cuts);
  expect(stock(edit({ type: "rotate_elements", ids: [first], angleDeg: -90 }, rotated)).rows[0]?.basis).toBe("Source match");
});

it("withholds a cloud's report when either its anchor or its plane moves out of overlap", () => {
  const id = "ac-201-C01";
  const cloud = model.elements[id];
  if (cloud?.kind !== "part" || !cloud.planeId) throw new Error("Missing cloud mount");
  const cloudReport: AcousticReport = { ...lab, product: "Cloud 50", mount: "cloud", gapMm: 80 };
  const before = edit({ type: "set_parameters", scope: "type", id, values: { ac_reports: JSON.stringify([cloudReport]) } });
  const row = (m: ModelState) => treatmentTakeoff(m.elements, [id]).rows[0];
  expect(row(before)).toMatchObject({ basis: "Source match", bands: lab.bands });
  const moved = edit({ type: "move_elements", ids: [id], delta: { x: 5000, y: 0 } }, before);
  const resized = edit({ type: "set_mounting_plane", planeId: cloud.planeId,
    corner1: { x: cloud.position.x + 500, y: cloud.position.y + 500 },
    corner2: { x: cloud.position.x + 1000, y: cloud.position.y + 1000 } }, before);
  for (const changed of [moved, resized]) {
    expect(changed.elements[id]).toMatchObject({ planeId: cloud.planeId, offsetMm: cloud.offsetMm });
    expect(row(JSON.parse(JSON.stringify(changed)))).toMatchObject({ basis: "Not proven / mount", bands: null });
  }
});
