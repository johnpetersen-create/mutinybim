/**
 * @jest-environment node
 *
 * A grouped (`itemize: false`) schedule row edit when some of the row's items
 * are locked: the edit changes the others and says how many it leaves alone,
 * instead of the whole row being refused after the person confirmed it.
 */
import {
  asRevision,
  builtinRegistryBuilder,
  DEFAULT_SETTINGS,
  freezeElements,
  planCommit,
  withUpgradePolicy,
  type Changeset,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type ScheduleDefinitionV2,
} from "../src";
import { openSchedule } from "../src/schedules/engine";

const NOW = () => "2026-12-08T00:00:00.000Z";
let seq = 0;
const log: Changeset[] = [];

function submit(model: ModelState, command: Command) {
  return withUpgradePolicy(() => true, () =>
    planCommit(model, [], { idempotencyKey: `grouped-lock-${++seq}`, baseRevision: model.revision, actor: { id: "u1", name: "Engineer", kind: "human" }, command }, NOW, log),
  );
}

function ok(model: ModelState, command: Command): { model: ModelState; changeset: Changeset } {
  const d = submit(model, command);
  if (!d.ok) throw new Error(`${command.type} failed: ${d.error.message}`);
  log.push(d.changeset);
  return { model: d.model, changeset: d.changeset };
}

const diffuser: PartTypeDefinition = {
  familyName: "Supply Diffuser",
  typeName: "24x24 Plaque",
  category: "air_terminal",
  typeParams: [{ name: "finish", label: "Finish", kind: "text", default: "White" }],
  typeValues: { finish: "White" },
  instanceParams: [{ name: "zone_note", label: "Zone note", kind: "text", default: "Open Office" }],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 100], size: [600, 600, 200] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "1.0.0" },
};

const grouped: ScheduleDefinitionV2 = {
  name: "Grouped diffusers",
  source: { kind: "classes", classes: ["mep.air_terminal"], includeSubclasses: true },
  columns: [
    { id: "type_name", kind: "field", path: "type_name", heading: "Type" },
    { id: "finish", kind: "parameter", path: "finish", heading: "Finish" },
    { id: "zone_note", kind: "parameter", path: "zone_note", heading: "Zone" },
  ],
  filters: [],
  sort: [{ path: "type_name", direction: "asc" }],
  groups: [{ path: "type_name", header: false, footer: false, totals: false }],
  grandTotals: false,
  itemize: false,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.5, emptyText: "" },
};

function seed(): ModelState {
  log.length = 0;
  let m: ModelState = { modelId: "grouped-row-locks", revision: asRevision(0), elements: freezeElements({}), connections: [], settings: DEFAULT_SETTINGS };
  m = ok(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 }).model;
  const place = (partId: string, x: number, zone: string, first: boolean): Command => ({
    type: "place_part", partId, typeId: "pt-sd-24", ...(first ? { partType: diffuser } : {}), levelId: "lvl-1",
    position: { x, y: 1000 }, offsetMm: 2700, mark: partId.toUpperCase(), values: { zone_note: zone },
  }) as Command;
  m = ok(m, place("sd-1", 1000, "North", true)).model;
  m = ok(m, place("sd-2", 4000, "South", false)).model;
  m = ok(m, place("sd-3", 7000, "East", false)).model;
  return m;
}

function planRow(model: ModelState, value: string) {
  const session = openSchedule(model, grouped, { registry: builtinRegistryBuilder().build(), viewId: "grouped", revision: model.revision });
  const rows = session.rows();
  expect(rows.rowCount).toBe(1);
  return session.planEdit({ rowKey: rows.rowKeys[0]!, columnId: "zone_note", value });
}

const zone = (m: ModelState, id: string) => {
  const el = m.elements[id];
  return el?.kind === "part" ? el.values.zone_note : undefined;
};

it("changes the unlocked items on the row, leaves the locked one, and undoes as one step", () => {
  const base = ok(seed(), { type: "set_element_locks", ids: ["sd-2"], locked: true } as Command).model;
  const plan = planRow(base, "West");
  expect(plan.ok).toBe(true);
  if (!plan.ok) return;
  expect(plan.affectedElementIds).toEqual(["sd-1", "sd-3"]);
  expect(plan.commands).toHaveLength(2);
  expect(plan.confirm).toBe("Changes 2 of 3 items on this row. 1 is locked and stays as it is.");

  const edit = ok(base, { type: "batch_edits", label: "Grouped row edit", commands: [...plan.commands] } as unknown as Command);
  expect([zone(edit.model, "sd-1"), zone(edit.model, "sd-2"), zone(edit.model, "sd-3")]).toEqual(["West", "South", "West"]);

  const undone = ok(edit.model, { type: "undo", revision: edit.changeset.revision } as Command).model;
  expect([zone(undone, "sd-1"), zone(undone, "sd-2"), zone(undone, "sd-3")]).toEqual(["North", "South", "East"]);
});

it("keeps a second visible row and the locked item unchanged", () => {
  let base = seed();
  base = ok(base, {
    type: "place_part", partId: "sd-unselected", typeId: "pt-sd-12",
    partType: { ...diffuser, typeName: "12x12 Plaque" }, levelId: "lvl-1",
    position: { x: 10000, y: 1000 }, offsetMm: 2700, mark: "SD-UNSELECTED",
    values: { zone_note: "Other zone" },
  } as Command).model;
  base = ok(base, { type: "set_element_locks", ids: ["sd-2"], locked: true } as Command).model;
  const session = openSchedule(base, grouped, { registry: builtinRegistryBuilder().build(), viewId: "grouped", revision: base.revision });
  const rows = session.rows();
  expect(rows.rowCount).toBe(2);
  expect(rows.elementIds).toEqual(["sd-unselected", "sd-1"]);
  const plan = session.planEdit({ rowKey: rows.rowKeys[1]!, columnId: "zone_note", value: "West" });
  expect(plan.ok).toBe(true);
  if (!plan.ok) return;
  expect(plan.affectedElementIds).toEqual(["sd-1", "sd-3"]);
  const edit = ok(base, { type: "batch_edits", label: "Grouped row edit", commands: [...plan.commands] } as unknown as Command);
  expect(zone(edit.model, "sd-1")).toBe("West");
  expect(zone(edit.model, "sd-3")).toBe("West");
  expect(edit.model.elements["sd-2"]).toEqual(base.elements["sd-2"]);
  expect(edit.model.elements["sd-unselected"]).toEqual(base.elements["sd-unselected"]);
});

it("leaves an item held by a locked group, the same as the commit would", () => {
  let m = seed();
  m = ok(m, { type: "create_group", groupId: "held", name: "Held" } as Command).model;
  m = ok(m, { type: "assign_elements_to_group", groupId: "held", ids: ["sd-1", "sd-3"] } as Command).model;
  m = ok(m, { type: "lock_group", groupId: "held", locked: true } as Command).model;
  const plan = planRow(m, "West");
  expect(plan.ok).toBe(true);
  if (!plan.ok) return;
  expect(plan.affectedElementIds).toEqual(["sd-2"]);
  expect(plan.confirm).toBe("Changes 1 of 3 items on this row. 2 are locked and stay as they are.");
  expect(submit(m, { type: "batch_edits", label: "Grouped row edit", commands: [...plan.commands] } as unknown as Command).ok).toBe(true);
});

it("refuses before asking when every item on the row is locked", () => {
  const base = ok(seed(), { type: "set_element_locks", ids: ["sd-1", "sd-2", "sd-3"], locked: true } as Command).model;
  expect(planRow(base, "West")).toEqual({ ok: false, reason: "All 3 items on this row are locked, so none can be changed. Unlock them first." });
});

it("keeps the plain all-items question when nothing on the row is locked", () => {
  const plan = planRow(seed(), "West");
  expect(plan.ok && plan.confirm).toBe("Changes all 3 items on this row");
  expect(plan.ok && plan.affectedElementIds).toEqual(["sd-1", "sd-2", "sd-3"]);
});

it("shows every instance for a shared type edit and refuses if any become locked", () => {
  const ids = ["sd-1", "sd-2", "sd-3"];
  const base = seed();
  const session = openSchedule(base, grouped, { registry: builtinRegistryBuilder().build(), viewId: "grouped", revision: base.revision });
  const plan = session.planEdit({ rowKey: session.rows().rowKeys[0]!, columnId: "finish", value: "Grey" });
  if (!plan.ok) throw new Error(plan.reason);
  expect(plan.scope).toBe("type");
  expect([...plan.affectedElementIds].sort()).toEqual(ids);
  expect(plan.confirm).toContain("3");
  expect(plan.commands).toHaveLength(1);
  const type = ok(base, plan.commands[0]!).model.elements["pt-sd-24"];
  expect(type?.kind === "part_type" && type.definition.typeValues.finish).toBe("Grey");

  for (const held of [["sd-1"], ids]) {
    const locked = ok(base, { type: "set_element_locks", ids: held, locked: true } as Command).model;
    const preview = openSchedule(locked, grouped, { registry: builtinRegistryBuilder().build(), viewId: "grouped", revision: locked.revision });
    const blocked = preview.planEdit({ rowKey: preview.rows().rowKeys[0]!, columnId: "finish", value: "Grey" });
    expect(blocked).toMatchObject({ ok: false, writeRefusal: true, reason: expect.stringContaining(`3 instances. ${held.length} `) });
    const stale = submit(locked, plan.commands[0]!);
    expect(stale).toMatchObject({ ok: false, error: { code: "locked", elementIds: expect.arrayContaining([...held, "pt-sd-24"]) } });
    const original = locked.elements["pt-sd-24"];
    expect(original?.kind === "part_type" && original.definition.typeValues.finish).toBe("White");
  }
});
