// SPDX-License-Identifier: Apache-2.0
import { commandSchema, fieldProviderRegistry, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { openSchedule } from "@permitzip/bim-kernel/schedules";
import { encodeSweepPoints } from "@permitzip/bim-pack-architecture";
import { installFirstPartyAddOns } from "../src";

const def: ScheduleDefinitionV2 = {
  name: "Duct clearance",
  source: { kind: "classes", classes: ["mep.duct"], includeSubclasses: true },
  columns: [{ id: "gap", kind: "field", path: "clearance.nearest" }],
  filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
  presentation: { kind: "list" }, display: { textSizeMm: 2.5, emptyText: "NONE" },
};

it("refreshes a duct-only clearance column when an add-on body is created, moved or removed", () => {
  installFirstPartyAddOns();
  const run = (model: ModelState, cmd: unknown) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(cmd) as Command));
    if (!result.ok) throw new Error(result.error.message);
    return { ...result.model, revision: (model.revision + 1) as Revision };
  };
  const empty: ModelState = { modelId: "duct", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = run(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  const base = run(level, {
    type: "route_run", idPrefix: "duct", levelId: "L1", domain: "duct", size: { shape: "round", diameter: 300 },
    system: { id: "sa", kind: "supply_air", name: "Supply air" }, elevationMm: 2000,
    points: [{ x: 0, y: 0 }, { x: 3000, y: 0 }],
  });
  const swept = (x: number) => run(base, {
    type: "create_element", elementId: "trim", levelId: "L1", kind: "architecture.sweep",
    placement: { kind: "line", start: { x, y: -1000 }, end: { x, y: 1000 } },
    values: {
      "architecture.sweep_section": encodeSweepPoints([{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: 100 }, { x: -100, y: 100 }]),
      "architecture.base_offset_mm": 2000,
    },
  });
  const open = (model: ModelState) => openSchedule(model, def, { viewId: "clearance", registry: fieldProviderRegistry(), revision: model.revision });
  const reading = (session: ReturnType<typeof open>) => [...session.rows().values.values()][0]?.values[0];
  const live = open(base);
  expect(reading(live)).toBe("Nothing within the clearance");
  let revision = Number(base.revision);
  for (const state of [swept(1400), swept(5000), swept(1400), base]) {
    const model = { ...state, revision: ++revision as Revision };
    live.apply({ model, revision, changedIds: state === base ? [] : ["trim"], removedIds: state === base ? ["trim"] : [] });
    expect(reading(live)).toEqual(reading(open(model)));
  }
  expect(reading(open(swept(1400)))).toMatch(/^Meets /);
});
