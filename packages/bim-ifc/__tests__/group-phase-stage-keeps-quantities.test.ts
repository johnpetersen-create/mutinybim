/**
 * @jest-environment node
 *
 * A group, a construction stage, or the phases an object is created and demolished in, say nothing of its shape: an export still writes the
 * file's own quantity sets and sizes for an imported object given one, by a person or by the import itself. The strict
 * check (`keptSetsCurrent`) still sees the change, and an object that was really edited stays edited. Synthetic STEP only.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_GROUP_ID, DEFAULT_PHASE_ID, executeCommand, keptQuantitiesHold, keptSetsCurrent, landImport, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, ifc, runScript, sliceModel } from "@permitzip/bim-script";
import { exportIfc, importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

beforeAll(() => installFirstPartyAddOns());

const run = (model: ModelState, ...commands: readonly Command[]): ModelState => commands.reduce((m, command) => {
  const done = withUpgradePolicy(() => true, () => executeCommand(m, command));
  if (!done.ok) throw new Error(JSON.stringify(done.error));
  return done.model;
}, model);

/** A wall with a door, a floor slab and a pump, each with a quantity set, and the wall with a width in a property set, landed in a model with two groups, a later phase and two construction stages. */
function landed(...first: readonly Command[]): ModelState {
  const host = run(hostModel(), { type: "create_group", groupId: "east", name: "East" }, { type: "create_group", groupId: "west", name: "West" }, { type: "create_phase", phaseId: "later", name: "Later" }, { type: "add_construction_stage", stageId: "shell", name: "Shell" }, { type: "add_construction_stage", stageId: "fit-out", name: "Fit-out" }, ...first);
  const f = IfcText.start();
  f.storey("Level 1", 0);
  const relate = (entity: string, set: string, on: number, value: number) =>
    f.add("IFCRELDEFINESBYPROPERTIES", `${f.guid()},$,$,$,(#${on}),#${f.add(entity, `${f.guid()},$,'${set}',$,${entity === "IFCPROPERTYSET" ? "" : "$,"}(#${value})`)}`);
  const quantity = (on: number, name: string) => relate("IFCELEMENTQUANTITY", name, on, f.add("IFCQUANTITYLENGTH", "'Length',$,$,4000.,$"));
  const wall = f.wall("Level 1", "A", [0, 0], 4000, 200, 3000);
  quantity(wall, "Qto_Wall");
  relate("IFCPROPERTYSET", "Pset_Survey", wall, f.add("IFCPROPERTYSINGLEVALUE", "'MeasuredWidth',$,IFCLENGTHMEASURE(200.),$"));
  quantity(f.door("Level 1", wall, [0, 0], 1500, 900, 2100, "D-1"), "Qto_Door");
  quantity(f.product("Level 1", "IFCSLAB", "Floor", [8000, 0, 0], f.body([f.extrude(f.rect(4000, 3000), 200)]), ".FLOOR."), "Qto_Slab");
  quantity(f.product("Level 1", "IFCPUMP", "Pump", [8000, 9000, 0], f.body([f.extrude(f.rect(600, 400), 500)]), ".CIRCULATOR."), "Qto_Pump");
  const land = landImport(host, importIfc(f.text(), { model: host, referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Filed", disciplines: ["architecture", "mechanical"] }).records);
  expect(land.dropped).toEqual([]);
  return land.model;
}

const SETS = ["Qto_Wall", "Qto_Door", "Qto_Slab", "Qto_Pump"] as const;
const carrying = (model: ModelState, set: string): BimElement => {
  const found = Object.values(model.elements).find((e) => JSON.stringify(Reflect.get(e, "provenance") ?? null).includes(`"${set}"`));
  if (!found) throw new Error(`nothing keeps ${set}`);
  return found;
};
const idsOf = (model: ModelState) => SETS.map((set) => carrying(model, set).id);
/** What an ordinary export writes of the file's quantities. */
const written = (model: ModelState) => {
  const { text, report } = exportIfc({ model, project: { id: "8a0c1d2e-3f40-4a5b-9c6d-7e8f90a1b2c3", name: "Filed" }, timeStamp: "2026-12-23T00:00:00Z" });
  return { sets: SETS.filter((s) => text.includes(`'${s}'`)), width: text.includes("'MeasuredWidth'"), edited: /shape changed during import or a later edit/.test(report.warnings.join("\n")) };
};
const ALL = { sets: [...SETS], width: true, edited: false };
const untouched = (model: ModelState) => SETS.filter((set) => keptSetsCurrent(carrying(model, set), model.elements));

const renameLevel = (model: ModelState, name: string): Command => {
  const level = model.elements[String(Reflect.get(carrying(model, "Qto_Pump"), "levelId"))];
  if (level?.kind !== "level") throw new Error("the pump is on no level");
  return { type: "update_level", levelId: level.id, name };
};
const moved = (model: ModelState): Command => ({ type: "move_wall", wallId: carrying(model, "Qto_Wall").id, delta: { x: 0, y: 500 } });
/** The wall edited: its own quantities and width go, and nothing else's. */
const WALL_EDITED = { sets: ["Qto_Door", "Qto_Slab", "Qto_Pump"], width: false, edited: true };

/** Every command that writes an object's group, phases or construction stage, each leaving it in one it didn't land in. */
const CHANGES: Readonly<Record<string, (ids: readonly string[]) => Command[]>> = {
  "put in a group": (ids) => [{ type: "assign_elements_to_group", ids: [...ids], groupId: "east" }],
  "moved from group to group": (ids) => [{ type: "assign_elements_to_group", ids: [...ids], groupId: "east" }, { type: "assign_elements_to_group", ids: [...ids], groupId: "west" }],
  "moved on when their group is deleted": (ids) => [{ type: "assign_elements_to_group", ids: [...ids], groupId: "east" }, { type: "delete_group", groupId: "east", moveTo: "west" }],
  "created in a later phase": (ids) => [{ type: "set_element_phases", ids: [...ids], phaseCreated: "later" }],
  "demolished": (ids) => [{ type: "demolish_elements", ids: [...ids], phaseId: "later" }],
  "put in a construction stage": (ids) => [{ type: "set_construction_stage", elementIds: [...ids], stageId: "shell" }],
  "moved from stage to stage": (ids) => [{ type: "set_construction_stage", elementIds: [...ids], stageId: "shell" }, { type: "set_construction_stage", elementIds: [...ids], stageId: "fit-out" }],
  "grouped, staged, phased and demolished": (ids) => [{ type: "assign_elements_to_group", ids: [...ids], groupId: "east" }, { type: "set_construction_stage", elementIds: [...ids], stageId: "shell" }, { type: "set_element_phases", ids: [...ids], phaseCreated: "later", phaseDemolished: "later" }],
};

describe.each(Object.entries(CHANGES))("objects %s", (_name, change) => {
  it("keep their quantities and sizes in an export, and the strict check sees each was changed", () => {
    const model = landed();
    expect([written(model), untouched(model)]).toEqual([ALL, [...SETS]]);
    const filed = run(model, ...change(idsOf(model)));
    expect(written(filed)).toEqual(ALL);
    expect(untouched(filed)).toEqual([]);
  });

  it("stay edited when edited before or after", () => {
    const model = landed();
    const filing = change(idsOf(model));
    expect(written(run(model, moved(model), ...filing))).toEqual(WALL_EDITED);
    expect(written(run(model, ...filing, moved(model)))).toEqual(WALL_EDITED);
  });

  it("keep them when their level is renamed before or after, and the strict check still sees the change", () => {
    const model = landed();
    const filing = change(idsOf(model));
    for (const commands of [[...filing, renameLevel(model, "Ground floor")], [renameLevel(model, "Ground floor"), ...filing]]) {
      const both = run(model, ...commands);
      expect(carrying(both, "Qto_Wall").partition?.level).toBe("Ground floor");
      expect(written(both)).toEqual(ALL);
      expect(untouched(both)).toEqual([]);
    }
    expect(written(run(model, ...filing, moved(model), renameLevel(model, "Ground floor")))).toEqual(WALL_EDITED);
  });
});

it("put back where they were, the strict check finds them untouched, also over a level rename", () => {
  const model = landed();
  const ids = [...idsOf(model)];
  const there: Command[] = [{ type: "assign_elements_to_group", ids, groupId: "east" }, { type: "demolish_elements", ids, phaseId: "later" }, { type: "set_construction_stage", elementIds: ids, stageId: "shell" }];
  const back: Command[] = [{ type: "assign_elements_to_group", ids, groupId: DEFAULT_GROUP_ID }, { type: "undemolish_elements", ids }];
  // Out of the stage by hand, or because it is deleted.
  const unstaged: Command[] = [{ type: "set_construction_stage", elementIds: ids, stageId: null }, { type: "delete_construction_stage", stageId: "shell" }];
  for (const between of [[], [renameLevel(model, "Ground floor")]]) {
    for (const unstage of unstaged) {
      const returned = run(model, ...there, ...between, ...back, unstage);
      expect(written(returned)).toEqual(ALL);
      expect(untouched(returned)).toEqual([...SETS]);
    }
  }
  expect(written(run(model, ...there, moved(model), ...back))).toEqual(WALL_EDITED);
});

it("an import made while another group and phase are active keeps its quantities, and the strict check sees both", () => {
  const model = landed({ type: "set_active_phase", phaseId: "later" }, { type: "set_active_group", groupId: "east" });
  expect(carrying(model, "Qto_Wall")).toMatchObject({ groupId: "east", phaseCreated: "later" });
  expect(written(model)).toEqual(ALL);
  expect(untouched(model)).toEqual([]);
  expect(written(run(model, renameLevel(model, "Ground floor")))).toEqual(ALL);
  expect(written(run(model, moved(model)))).toEqual(WALL_EDITED);
  const ids = [...idsOf(model)];
  expect(untouched(run(model, { type: "assign_elements_to_group", ids, groupId: DEFAULT_GROUP_ID }, { type: "set_element_phases", ids, phaseCreated: DEFAULT_PHASE_ID }))).toEqual([...SETS]);
});

it("a door in another phase than its wall leaves the wall's quantities as they are", () => {
  const model = landed();
  const door = carrying(model, "Qto_Door").id;
  const later = run(model, { type: "demolish_elements", ids: [door], phaseId: "later" });
  expect(written(later)).toEqual(ALL);
  expect(untouched(later)).toEqual(["Qto_Wall", "Qto_Slab", "Qto_Pump"]);
});

it("a script reads the same answer (ifc.keptSets)", async () => {
  const model = landed();
  const id = carrying(model, "Qto_Wall").id;
  const read = async (m: ModelState) => {
    const script = defineScript({ kind: "layout", reads: { ids: [id] }, parameters: {}, run: (ctx) => ctx.report("current", ifc.keptSets(ctx, id).quantitiesCurrent) });
    const out = await runScript(script, { slice: sliceModel(m, script.manifest.reads, [], []), values: {}, scriptHash: "sha256:filed" });
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    return out.report?.map((r) => r.value);
  };
  const filed = run(model, { type: "assign_elements_to_group", ids: [id], groupId: "east" });
  expect(await read(filed)).toEqual([true]);
  expect(await read(run(filed, moved(filed)))).toEqual([false]);
  expect(keptQuantitiesHold(carrying(filed, "Qto_Wall"), filed.elements)).toBe(true);
});
