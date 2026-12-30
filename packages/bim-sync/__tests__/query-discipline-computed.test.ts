/**
 * @jest-environment node
 *
 * bim_query_elements filters by discipline. A service link is stored in the
 * global partition (architecture) and a sheet in the default partition
 * (mechanical), so filtering by partition found no electrical circuits and
 * called every E-sheet mechanical. The discipline is now computed on read:
 * a link reads as its trade, a sheet as the discipline its number names.
 * Stored partitions are unchanged, so existing models need no migration.
 */
import { coveringResponsibilities, freezeElements, GLOBAL_PARTITION, modelCoverageContext, partitionKey, partitionOf, SHEET_MARKUPS_FEATURE, withUpgradePolicy, type BimElement, type Responsibility } from "@permitzip/bim-kernel";
import { elementDiscipline, inspectNetwork, queryElements, sheetNumberDiscipline, summarizeModel } from "../src";
import { Building, referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";

function model() {
  const b = referenceDistribution();
  b.ok({ type: "create_sheet", sheetId: "s-e", number: "E-101", name: "Power plan" });
  b.ok({ type: "create_sheet", sheetId: "s-m", number: "M-101", name: "HVAC plan" });
  b.ok({ type: "create_sheet", sheetId: "s-fp", number: "FP-201", name: "Sprinklers" });
  b.ok({ type: "create_sheet", sheetId: "s-x", number: "COVER", name: "Cover" });
  return b.head;
}

describe("discipline computed on read", () => {
  it("names a sheet's discipline from its number", () => {
    expect(["E-101", "E1.01", "M-101", "P-201", "FP-201", "S-001", "A-101", "G-001", "COVER", "101"].map(sheetNumberDiscipline)).toEqual(["electrical", "electrical", "mechanical", "plumbing", "fire_protection", "structure", "architecture", "general", null, null]);
  });

  it("stored partitions stay as they were (no rewrite)", () => {
    const m = model();
    const link = m.elements["f-h1"] as BimElement;
    expect(partitionOf(link).discipline).toBe("architecture");
    expect(elementDiscipline(link)).toBe("electrical");
    const sheet = m.elements["s-e"] as BimElement;
    expect(elementDiscipline(sheet)).toBe("electrical");
  });

  it("query discipline: electrical finds the feeders, and E-sheets only", () => {
    const m = model();
    const links = queryElements(m, { kinds: ["service_link"], discipline: "electrical" });
    expect(links.rows.map((r) => r.id).sort()).toEqual(["f-h1", "f-l1", "f-t1"]);
    expect(queryElements(m, { kinds: ["service_link"], discipline: "architecture" }).total).toBe(0);
    expect(queryElements(m, { kinds: ["sheet"], discipline: "electrical" }).rows.map((r) => r.id)).toEqual(["s-e"]);
    // COVER names no discipline, so it keeps its stored one.
    const mech = queryElements(m, { kinds: ["sheet"], discipline: "mechanical" }).rows.map((r) => r.id);
    expect(mech).toContain("s-m");
    expect(mech).not.toContain("s-e");
    expect(elementDiscipline(m.elements["s-x"] as BimElement)).toBe(partitionOf(m.elements["s-x"] as BimElement).discipline);
    expect(queryElements(m, { kinds: ["sheet"], discipline: "fire_protection" }).rows.map((r) => r.id)).toEqual(["s-fp"]);
  });

  it("honors model order, scope, unique totals and limits when reading specific ids", () => {
    const head = model();
    const m = { ...head, elements: freezeElements(head.elements) };
    const ids = ["s-fp", "missing", "s-m", "s-e", "s-m", "constructor"];
    expect(queryElements(m, { ids, limit: 1 })).toMatchObject({ total: 3, rows: [{ id: "s-e" }] });
    expect(queryElements(m, { ids, discipline: "mechanical" })).toMatchObject({ total: 1, rows: [{ id: "s-m" }] });
    expect(queryElements(m, { ids: [] })).toMatchObject({ total: 0, rows: [] });
  });

  it("uses the same electrical areas for filters, rows and summary counts", () => {
    const m = model();
    const rows = queryElements(m, { discipline: "electrical" }).rows;
    const summary = summarizeModel(m);
    const areas = summary.areas.filter(area => area.discipline === "electrical");
    expect(rows.some(row => row.id === "s-e")).toBe(true);
    expect(rows.some(row => row.id === "f-h1")).toBe(true);
    for (const row of rows) expect(areas.map(area => partitionKey(area))).toContain(row.area);
    expect(areas.reduce((n, area) => n + area.elements, 0)).toBe(rows.length);
  });

  it("a discipline the sheet was given wins over its number", () => {
    const b = referenceDistribution();
    b.ok({ type: "create_sheet", sheetId: "s-g", number: "E-900", name: "Coordination", discipline: "general" });
    expect(elementDiscipline(b.head.elements["s-g"] as BimElement)).toBe("general");
  });
});

describe("sheet-owned drawing items", () => {
  const b = new Building();
  b.ok({ type: "create_sheet", sheetId: "sheet", number: "E-901", name: "Coordination", discipline: "plumbing" });
  b.ok({ type: "create_view", viewId: "view", viewType: "detail", name: "Detail", props: { discipline: "structure" } });
  for (const ownerId of ["sheet", "view"]) {
    b.ok({ type: "create_text_note", ownerId, itemId: `note-${ownerId}`, at: { x: 40, y: 50 }, width: 80,
      paragraphs: [{ runs: [{ text: "Test note" }] }] });
  }
  b.ok({ type: "add_drawing_item", itemId: "line", ownerId: "sheet", shape: "line", points: [{ x: 10, y: 10 }, { x: 40, y: 10 }] });
  withUpgradePolicy(f => f === SHEET_MARKUPS_FEATURE, () => b.ok({ type: "add_sheet_markup", itemId: "review", sheetId: "sheet", points: [{ x: 10, y: 20 }, { x: 20, y: 20 }],
    markup: { tool: "marker", color: "#dc2626", widthMm: 1.8, status: "open" } }));
  const m = b.head;
  const note = m.elements["note-sheet"];
  if (note?.kind !== "drawing_item") throw new Error("Missing note");

  it("finds the sheet, its text and line together without reassigning review", () => {
    expect(queryElements(m, { discipline: "plumbing" }).rows.map(r => r.id).sort()).toEqual(["line", "note-sheet", "sheet"]);
    expect(inspectNetwork(m, note.id)?.element.area).toBe("project|documents|plumbing");
    expect(summarizeModel(m).areas).toContainEqual({ level: "project", zone: "documents", discipline: "plumbing", elements: 3 });
    expect(queryElements(m, { kinds: ["drawing_item"], discipline: "mechanical" }).total).toBe(0);
    expect(partitionOf(note).discipline).toBe("mechanical");
    expect(modelCoverageContext(m).disciplineOf(note)).toBe("mechanical");
  });

  it("follows the current sheet number when its explicit discipline is cleared", () => {
    b.ok({ type: "set_sheet_properties", sheetId: "sheet", discipline: null });
    expect(queryElements(b.head, { ids: [note.id], discipline: "electrical" }).total).toBe(1);
  });

  it("preserves markups, view notes, unavailable owners and independent assignments", () => {
    expect(inspectNetwork(m, "review")?.element.area).toBe("project|documents|documentation");
    expect(inspectNetwork(m, "note-view")?.element.area).toBe("project|documents|structure");
    const partial = { ...m, elements: { [note.id]: note } };
    expect(inspectNetwork(partial, note.id)?.element.area).toBe("project|documents|mechanical");
    const assigned = { ...note, partition: { ...partitionOf(note), discipline: "civil" } };
    const changed = { ...m, elements: { ...m.elements, [note.id]: assigned } };
    expect(inspectNetwork(changed, note.id)?.element.area).toBe("project|documents|civil");
  });
});

it("finds a viewport with its sheet and leaves the placed view and review scope alone", () => {
  const b = new Building();
  b.ok({ type: "create_sheet", sheetId: "sheet", number: "A-201", name: "Framing", discipline: "structure" });
  b.ok({ type: "create_view", viewId: "detail", viewType: "detail", name: "Flashing", props: { discipline: "architecture" } });
  b.ok({ type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "detail", center: { x: 300, y: 250 } });
  const m = b.head;
  const vp = m.elements.vp;
  if (vp?.kind !== "viewport") throw new Error("Missing viewport");

  expect(queryElements(m, { discipline: "structure" }).rows.map(r => r.id).sort()).toEqual(["sheet", "vp"]);
  expect(inspectNetwork(m, "vp")?.element.area).toBe("project|documents|structure");
  expect(inspectNetwork(m, "detail")?.element.area).toBe("project|documents|architecture");
  expect(summarizeModel(m).areas).toContainEqual({ level: "project", zone: "documents", discipline: "structure", elements: 2 });
  expect(modelCoverageContext(m).disciplineOf(vp)).toBe("mechanical");
  expect(elementDiscipline(vp)).toBe("mechanical");
  expect(elementDiscipline({ ...vp, partition: { ...partitionOf(vp), discipline: "civil" } }, m.elements)).toBe("civil");

  b.ok({ type: "set_sheet_properties", sheetId: "sheet", discipline: null });
  expect(queryElements(b.head, { kinds: ["viewport"], discipline: "architecture" }).total).toBe(1);
});

describe("routed system discipline", () => {
  const building = new Building();
  for (const [id, kind, y] of [["loop", "domestic_hot_water_return", 0], ["cool", "hydronic_return", 500]] as const) {
    building.ok({ type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "pipe", system: { id, kind, name: "Return" },
      size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, elevationMm: 2400, points: [{ x: 0, y }, { x: 5000, y }] });
  }
  const head = building.head;
  const loop = head.elements.loop;
  if (loop?.kind !== "mep_system") throw new Error("Missing routed system");

  it("queries, network inspection and summary use the service, keeping the stored global dependency", () => {
    expect(partitionOf(loop)).toEqual(GLOBAL_PARTITION);
    expect(queryElements(head, { kinds: ["mep_system"], discipline: "plumbing" }).rows).toMatchObject([{ id: "loop", area: "*|*|plumbing" }]);
    expect(queryElements(head, { kinds: ["mep_system"], discipline: "mechanical" }).rows).toMatchObject([{ id: "cool" }]);
    expect(queryElements(head, { kinds: ["mep_system"], discipline: "architecture" }).total).toBe(0);
    expect(inspectNetwork(head, "loop")?.element.area).toBe("*|*|plumbing");
    expect(summarizeModel(head).areas).toContainEqual({ ...GLOBAL_PARTITION, discipline: "plumbing", elements: 1 });
  });

  it("the accepted system reviewer covers both records, while unrelated and unaccepted rows do not", () => {
    const run = head.elements["loop-s1"];
    if (!run) throw new Error("Missing run");
    const row: Responsibility = { id: "review", party: { kind: "person", ref: "designer", label: "Designer" },
      discipline: "plumbing", acceptedAt: "2026-10-20T00:00:00Z" };
    const ctx = modelCoverageContext(head);
    const other = [{ ...row, discipline: "architecture" }, { ...row, id: "other", scope: { systems: ["cool"] } },
      { ...row, id: "unchecked", acceptedAt: undefined }];
    expect(coveringResponsibilities([loop], other, ctx)[0]?.fallback).toBe("project_lead");
    for (const key of [loop.id, loop.systemKind]) {
      const mine = { ...row, scope: { systems: [key] } };
      expect(coveringResponsibilities([loop, run], [...other, mine], ctx).map(c => c.covering)).toEqual([[mine], [mine]]);
    }
  });

  it("preserves explicit assignments, unknown kinds and inconsistent domains", () => {
    expect(elementDiscipline({ ...loop, partition: { ...GLOBAL_PARTITION, discipline: "civil" } })).toBe("civil");
    expect(elementDiscipline({ ...loop, systemKind: "future.loop" })).toBe(GLOBAL_PARTITION.discipline);
    expect(elementDiscipline({ ...loop, domain: "duct" })).toBe(GLOBAL_PARTITION.discipline);
  });
});
