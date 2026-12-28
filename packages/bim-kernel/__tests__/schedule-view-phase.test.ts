/** @jest-environment node */
import { drawScheduleView, type Primitive, type ScheduleDefinition } from "../src";
import { openSchedule, scheduleChangeFromChangeset, scheduleV1ToV2 } from "../src/schedules/engine";
import { twoLevels } from "./a13a-fixtures";

const legacy: ScheduleDefinition = { category: "generic", columns: [{ field: "type_name" }, { field: "count" }], itemize: false };
const list = scheduleV1ToV2(legacy);
const complete = { phaseId: "pilot", phaseFilterId: "pf-complete" };

function fixture() {
  const model = twoLevels();
  model.ok({ type: "create_phase", phaseId: "pilot", name: "Pilot", after: "phase-existing" });
  model.ok({ type: "create_phase", phaseId: "removal", name: "Removal", after: "pilot" });
  const partType = {
    familyName: "Test marker", typeName: "Marker", category: "generic",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [], symbol: [{ kind: "rect", center: [0, 0], size: [150, 50] }], tagFields: ["mark"],
    geometry: [{ kind: "box", center: [0, 0, 100], size: [150, 50, 200] }],
    source: { kind: "builtin", libraryVersion: "1.0.0" },
  };
  for (const [n, id] of ["kept", "trial", "later1", "later2"].entries()) {
    model.ok({ type: "place_part", partId: id, typeId: "marker", ...(n === 0 ? { partType } : {}),
      levelId: "L1", position: { x: 1000 * n, y: 0 }, offsetMm: 0, mark: id });
  }
  model.ok({ type: "set_element_phases", ids: ["kept"], phaseCreated: "phase-existing" });
  model.ok({ type: "set_element_phases", ids: ["trial"], phaseCreated: "pilot", phaseDemolished: "removal" });
  model.ok({ type: "set_element_phases", ids: ["later1", "later2"], phaseCreated: "phase-new" });
  model.ok({ type: "create_view", viewId: "markers", viewType: "schedule", name: "Markers", props: { scheduleV2: list, ...complete } });
  return model;
}

it("filters before combining and admits newly visible rows as the view, items and phase filter change", () => {
  const m = fixture();
  const open = () => openSchedule(m.head, list, { viewId: "markers", revision: m.head.revision });
  const live = open();
  const check = (ids: string[]) => {
    expect(live.rows().rowElementIds).toEqual([ids]);
    expect(live.rows()).toEqual(open().rows());
  };
  check(["kept", "trial"]);
  expect(live.reads?.().kinds).toContain("organization");
  const step = (command: Parameters<typeof m.ok>[0]) => {
    const change = m.ok(command);
    live.apply(scheduleChangeFromChangeset(change, m.head));
  };
  step({ type: "set_view_properties", viewId: "markers", props: { phaseId: "removal" } });
  check(["kept"]);
  step({ type: "set_view_properties", viewId: "markers", props: { phaseId: "phase-new" } });
  check(["kept", "later1", "later2"]);
  step({ type: "set_view_properties", viewId: "markers", props: { phaseFilterId: "pf-new" } });
  check(["later1", "later2"]);
  step({ type: "update_phase_filter", filterId: "pf-new", statuses: { existing: "halftone" } });
  check(["kept", "later1", "later2"]);
  step({ type: "set_element_phases", ids: ["later2"], phaseCreated: "pilot", phaseDemolished: "removal" });
  check(["kept", "later1"]);
});

it("keeps unscoped lists phase independent and shares no phase-specific result between views of one list", () => {
  const { head } = fixture();
  const all = openSchedule(head, list, { viewId: "unscoped", revision: head.revision });
  expect(all.reads?.().kinds).not.toContain("organization");
  expect(all.rows().rowElementIds).toEqual([["kept", "later1", "later2", "trial"]]);
  for (const spec of [{ schedule: legacy }, { scheduleV2: list }]) {
    const printed = (props: { phaseId?: string; phaseFilterId?: string }) => {
      const prims: Primitive[] = [];
      drawScheduleView(prims, head, { ...spec, ...props }, { x: 0, y: 0 });
      return prims.flatMap(p => "text" in p ? [p.text] : []).join(" ");
    };
    expect(printed({})).toMatch(/\b4\b/);
    expect(printed(complete)).toMatch(/\b2\b/);
    expect(printed({ ...complete, phaseId: "removal" })).toMatch(/\b1\b/);
    expect(printed({ phaseId: "removal", phaseFilterId: "pf-existing-demo" })).toMatch(/\b2\b/);
    expect(printed({ ...complete, phaseId: "phase-new" })).toMatch(/\b3\b/);
    expect(printed({})).toMatch(/\b4\b/);
  }
});

it("uses drawing defaults when only one phase property is set and respects each status on an itemized list", () => {
  const m = fixture();
  m.ok({ type: "set_element_phases", ids: ["later2"], phaseCreated: "removal", phaseDemolished: "removal" });
  const next = { ...list, itemize: true };
  const visible = (phase: { phaseId?: string; phaseFilterId?: string }) =>
    openSchedule(m.head, next, { viewId: "paper", revision: m.head.revision, phase }).rows().elementIds.slice().sort();
  expect(visible({ phaseId: "removal" })).toEqual(["kept", "later2", "trial"]);
  expect(visible({ phaseId: "removal", phaseFilterId: "pf-complete" })).toEqual(["kept"]);
  expect(visible({ phaseFilterId: "pf-complete" })).toEqual(["kept", "later1"]);
  expect(visible({})).toEqual(["kept", "later1", "later2", "trial"]);
  if (next.source.kind !== "classes") throw new Error("Expected a class list");
  const source = { ...next.source, scope: { phase: "pilot" } };
  expect(() => openSchedule(m.head, { ...next, source }, { viewId: "markers", revision: m.head.revision })).toThrow(/by phase/);
});
