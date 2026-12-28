/**
 * @jest-environment node
 *
 * Renaming a level writes its new name into everything on it. That is no edit of an imported object there, so an
 * export still writes the file's own quantity sets and sizes for it. An object that was edited stays edited, and
 * so does one moved to another level. Synthetic STEP only.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { executeCommand, GLOBAL_PARTITION, keptSetsCurrent, keptSetsFingerprint, landImport, modelLevels, rebaseCommands, threeWayMerge, withUpgradePolicy, type BimElement, type Command, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, Sequencer } from "@permitzip/bim-sync";
import { exportIfc, importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

beforeAll(() => installFirstPartyAddOns());

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Renamed level", disciplines: ["architecture", "mechanical"] };

/** On Level 1 two walls, one with a door, a floor slab, a pump (a generic part) and a desk; on Level 2 a wall, on Level 3 another. Each has a quantity set, the first wall also a width in a property set. */
function landed(): ModelState {
  const f = IfcText.start();
  f.storey("Level 1", 0);
  f.storey("Level 2", 4000);
  f.storey("Level 3", 8000);
  const relate = (entity: string, set: string, on: number, values: readonly number[]) =>
    f.add("IFCRELDEFINESBYPROPERTIES", `${f.guid()},$,$,$,(#${on}),#${f.add(entity, `${f.guid()},$,'${set}',$,${entity === "IFCPROPERTYSET" ? "" : "$,"}(${values.map((v) => `#${v}`).join(",")})`)}`);
  const quantity = (on: number, name: string) => relate("IFCELEMENTQUANTITY", name, on, [f.add("IFCQUANTITYLENGTH", "'Length',$,$,4000.,$")]);
  const a = f.wall("Level 1", "A", [0, 0], 4000, 200, 3000);
  relate("IFCPROPERTYSET", "Pset_Survey", a, [f.add("IFCPROPERTYSINGLEVALUE", "'MeasuredWidth',$,IFCLENGTHMEASURE(200.),$"), f.add("IFCPROPERTYSINGLEVALUE", "'Note',$,IFCLABEL('dry'),$")]);
  quantity(a, "Qto_A");
  quantity(f.door("Level 1", a, [0, 0], 1500, 900, 2100, "D-1"), "Qto_Door");
  quantity(f.wall("Level 1", "B", [0, 6000], 4000, 200, 3000), "Qto_B");
  quantity(f.product("Level 1", "IFCSLAB", "Floor", [8000, 0, 0], f.body([f.extrude(f.rect(4000, 3000), 200)]), ".FLOOR."), "Qto_Slab");
  quantity(f.product("Level 1", "IFCFURNITURE", "Desk", [8000, 6000, 0], f.body([f.extrude(f.rect(1600, 800), 740)]), "$"), "Qto_Desk");
  quantity(f.product("Level 1", "IFCPUMP", "Pump", [8000, 9000, 0], f.body([f.extrude(f.rect(600, 400), 500)]), ".CIRCULATOR."), "Qto_Pump");
  quantity(f.wall("Level 2", "C", [0, 0], 4000, 200, 3000), "Qto_C");
  quantity(f.wall("Level 3", "D", [0, 0], 4000, 200, 3000), "Qto_D");
  const land = landImport(opts.model, importIfc(f.text(), opts).records);
  expect(land.dropped).toEqual([]);
  // A wall, a door, a native slab, a generic part and a component: the kinds an imported object lands as.
  expect(["Qto_A", "Qto_Door", "Qto_Slab", "Qto_Pump", "Qto_Desk"].map((set) => carrying(land.model, set).kind)).toEqual(["wall", "opening", "slab", "part", "component"]);
  return land.model;
}

const run = (model: ModelState, ...commands: readonly Command[]): ModelState => commands.reduce((m, command) => {
  const done = withUpgradePolicy(() => true, () => executeCommand(m, command));
  if (!done.ok) throw new Error(JSON.stringify(done.error));
  return done.model;
}, model);

const levelId = (model: ModelState, name: string): string => {
  const level = Object.values(model.elements).find((e) => e.kind === "level" && e.name === name);
  if (!level) throw new Error(`no level ${name}`);
  return level.id;
};
const rename = (model: ModelState, from: string, to: string): Command => ({ type: "update_level", levelId: levelId(model, from), name: to });

const carrying = (model: ModelState, set: string): BimElement => {
  const found = Object.values(model.elements).find((e) => JSON.stringify(Reflect.get(e, "provenance") ?? null).includes(`"${set}"`));
  if (!found) throw new Error(`nothing keeps ${set}`);
  return found;
};
const SETS = ["Qto_A", "Qto_Door", "Qto_B", "Qto_Slab", "Qto_Pump", "Qto_Desk", "Qto_C", "Qto_D"] as const;
/** The quantity sets an ordinary export writes, and whether the width in the property set is written. */
const written = (model: ModelState) => {
  const { text, report } = exportIfc({ model, project: { id: "8a0c1d2e-3f40-4a5b-9c6d-7e8f90a1b2c3", name: "Renamed level" }, timeStamp: "2026-12-23T00:00:00Z" });
  return { sets: SETS.filter((s) => text.includes(`'${s}'`)), width: text.includes("'MeasuredWidth'"), note: text.includes("'Note'"), edited: /kept from imported files left out/.test(report.warnings.join("\n")) };
};
const ALL = { sets: [...SETS], width: true, note: true, edited: false };
const WITHOUT_B = SETS.filter((s) => s !== "Qto_B");
const moveB = (model: ModelState): Command => ({ type: "move_wall", wallId: carrying(model, "Qto_B").id, delta: { x: 0, y: 500 } });

it("a renamed level's imported objects keep their quantity sets and sizes in an export", () => {
  const model = landed();
  expect(written(model)).toEqual(ALL);
  const renamed = run(model, rename(model, "Level 1", "Ground floor"));
  expect(carrying(renamed, "Qto_A").partition?.level).toBe("Ground floor");
  expect(written(renamed)).toEqual(ALL);
  // Renamed again, both levels, moved up as well, and back.
  const more = run(renamed, rename(renamed, "Ground floor", "L1"), rename(renamed, "Level 2", "Ground floor"), { type: "update_level", levelId: levelId(renamed, "Level 2"), name: "Upper", elevationMm: 4300 });
  expect(written(more)).toEqual(ALL);
  expect(written(run(renamed, rename(renamed, "Ground floor", "Level 1")))).toEqual(ALL);
});

it("the order the model holds its records in makes no difference", () => {
  const model = landed();
  const reversed: ModelState = { ...model, elements: Object.fromEntries(Object.entries(model.elements).reverse()) };
  for (const m of [model, reversed]) {
    const renamed = run(m, rename(m, "Level 1", "Ground floor"));
    for (const set of SETS) expect([set, keptSetsCurrent(carrying(renamed, set), renamed.elements)]).toEqual([set, true]);
  }
});

it("an edited slab or part stays edited, alone", () => {
  const model = landed();
  for (const set of ["Qto_Slab", "Qto_Pump", "Qto_Desk"] as const) {
    const id = carrying(model, set).id;
    // A slab isn't moved on its own.
    const changed = run(model, set === "Qto_Slab" ? { type: "set_element_values", elementIds: [id], values: { "ifc.review_note": "changed" } } : { type: "move_elements", ids: [id], delta: { x: 0, y: 700 } });
    expect(written(run(changed, rename(changed, "Level 1", "Ground floor"))).sets).toEqual(SETS.filter((s) => s !== set));
  }
});

it("two levels that swap names keep theirs apart", () => {
  const model = landed();
  const [one, two] = [levelId(model, "Level 1"), levelId(model, "Level 2")];
  const swapped = run(model, { type: "update_level", levelId: one, name: "Spare" }, { type: "update_level", levelId: two, name: "Level 1" }, { type: "update_level", levelId: one, name: "Level 2" });
  expect([carrying(swapped, "Qto_A").partition?.level, carrying(swapped, "Qto_C").partition?.level]).toEqual(["Level 2", "Level 1"]);
  expect(written(swapped)).toEqual(ALL);
});

it("storeys renamed together in the linked model keep theirs too", () => {
  // The model's levels as the app's own commands make them, in the global partition, each tied to its storey.
  const { elements, ...rest } = landed();
  const model: ModelState = { ...rest, elements: Object.fromEntries(Object.entries(elements).map(([id, el]) => [id, el.kind === "level" ? { ...el, partition: GLOBAL_PARTITION } : el])) };
  const tied = modelLevels(model).sort((a, b) => a.elevationMm - b.elevationMm).map((l) => ({ levelId: l.id, storeyId: l.source?.storeyId ?? `own-${l.id}`, elevationMm: l.elevationMm }));
  expect(tied).toHaveLength(3);
  const sync = (names: readonly string[]): Command => ({ type: "sync_levels", referenceId: "ref", storeys: tied.map((l, i) => ({ ...l, levelId: `new-${i}`, name: names[i] ?? "" })) });
  const floors = (m: ModelState) => [modelLevels(m).sort((a, b) => a.elevationMm - b.elevationMm).map((l) => l.name), ["Qto_A", "Qto_C", "Qto_D"].map((set) => carrying(m, set).partition?.level)];
  // Each takes the name the one below had: no object may follow two of the renames.
  const down = ["Level 0", "Level 1", "Level 2"];
  const up = ["Level 1", "Level 2", "Level 3"];
  const lowered = run(model, sync(up), sync(down));
  expect(floors(lowered)).toEqual([down, down]);
  expect(written(lowered)).toEqual(ALL);
  // One that was edited stays edited, alone.
  expect(written(run(model, sync(up), moveB(model), sync(down)))).toEqual({ ...ALL, sets: WITHOUT_B, edited: true });
});

it("levels an import stored without a partition keep theirs through a rename and a sync, also beside a second copy", () => {
  const now = landed();
  const elements = Object.fromEntries(Object.entries(now.elements).map(([id, el]) => {
    if (el.kind !== "level") return [id, el];
    const { partition: _stated, ...bare } = el;
    // Level 1 is the host model's own; here it came with the file too.
    return [id, { ...bare, source: el.source ?? { referenceId: "ref", storeyId: `own-${id}`, storeyName: el.name } } as BimElement];
  }));
  const old: ModelState = { ...now, elements };
  const floors = modelLevels(old).sort((a, b) => a.elevationMm - b.elevationMm);
  expect(floors.map((l) => l.partition)).toEqual([undefined, undefined, undefined]);
  const names = ["Entry", "Middle", "Top"];
  const sync = (tag: string): Command => ({ type: "sync_levels", referenceId: "ref", storeys: floors.map((l, i) => ({ storeyId: tag ? `${tag}-${i}` : l.source?.storeyId ?? "", levelId: `new-${tag}${i}`, name: names[i] ?? "", elevationMm: l.elevationMm })) });
  // The second copies a sync used to add beside them, with their partition stated.
  const second = floors.map((l) => ({ ...l, id: `second-${l.id}` as ElementId, partition: GLOBAL_PARTITION }));
  const both: ModelState = { ...old, elements: { ...old.elements, ...Object.fromEntries(second.map((l) => [l.id, l])) } };
  for (const [model, ground] of [[old, floors[0]], [both, second[0]]] as const) {
    if (!ground) throw new Error("no ground floor");
    expect(written(model)).toEqual(ALL);
    const renamed = run(model, { type: "update_level", levelId: ground.id, name: "Ground floor" });
    expect(carrying(renamed, "Qto_A").partition?.level).toBe("Ground floor");
    expect(written(renamed)).toEqual(ALL);
    expect(written(run(renamed, sync("returned")))).toEqual(ALL);
    const synced = run(model, sync(""));
    expect(["Qto_A", "Qto_C", "Qto_D"].map((set) => carrying(synced, set).partition?.level)).toEqual(names);
    expect(written(synced)).toEqual(ALL);
    // One that was edited stays edited, alone.
    expect(written(run(model, moveB(model), sync("")))).toEqual({ ...ALL, sets: WITHOUT_B, edited: true });
  }
});

it("an object edited before or after the rename stays edited, alone", () => {
  const model = landed();
  const edited = { ...ALL, sets: WITHOUT_B, edited: true };
  expect(written(run(model, moveB(model), rename(model, "Level 1", "Ground floor")))).toEqual(edited);
  expect(written(run(model, rename(model, "Level 1", "Ground floor"), moveB(model)))).toEqual(edited);
  // A door taken out of a wall, then the rename.
  const doorless = run(model, { type: "delete_elements", ids: [carrying(model, "Qto_Door").id], policy: "refuse" }, rename(model, "Level 1", "Ground floor"));
  expect(written(doorless)).toEqual({ sets: ["Qto_B", "Qto_Slab", "Qto_Pump", "Qto_Desk", "Qto_C", "Qto_D"], width: false, note: true, edited: true });
});

it("a wall the same command also stretches is edited; one only renamed around isn't", () => {
  const model = landed();
  // B as an import would leave it with its top tied to Level 2: its height follows both levels.
  const b = carrying(model, "Qto_B");
  if (b.kind !== "wall" || !b.provenance) throw new Error("no wall");
  const tied = { ...b, height: 4000, placement: { kind: "line", levelId: levelId(model, "Level 1"), startOffsetMm: 0, endOffsetMm: 0, topLevelId: levelId(model, "Level 2") } } as unknown as BimElement;
  const start: ModelState = { ...model, elements: { ...model.elements, [b.id]: { ...tied, provenance: { ...b.provenance, ifcSetsOf: keptSetsFingerprint(tied) } } as BimElement } };
  const current = (m: ModelState) => keptSetsCurrent(m.elements[b.id] as BimElement, m.elements);
  expect(current(run(start, rename(start, "Level 1", "Ground floor")))).toBe(true);
  const stretched = run(start, { type: "update_level", levelId: levelId(start, "Level 1"), name: "Ground floor", elevationMm: -300 });
  expect(stretched.elements[b.id]).toMatchObject({ height: 4300, partition: { level: "Ground floor" } });
  expect(current(stretched)).toBe(false);
});

it("undoing the rename, and undoing that, keep them", async () => {
  const model = landed();
  const store = new InMemoryCommitStore(model);
  const sequencer = await Sequencer.start(store);
  const submit = async (command: Command) => {
    const { revision } = await store.head();
    const answer = await sequencer.submit({ idempotencyKey: `undo-level-rename-${revision}`, baseRevision: revision, actor: { id: "avery", name: "Avery", kind: "human" }, command });
    expect(answer).toMatchObject({ status: "committed" });
    return store.head();
  };
  const renamed = await submit(rename(model, "Level 1", "Ground floor"));
  expect(written(renamed)).toEqual(ALL);
  const undone = await submit({ type: "undo", revision: renamed.revision });
  expect(carrying(undone, "Qto_A").partition?.level).toBe("Level 1");
  expect(written(undone)).toEqual(ALL);
  // Undo puts back the very stamps the import gave.
  const stamps = (m: ModelState) => SETS.map((set) => Reflect.get(Reflect.get(carrying(m, set), "provenance") as object, "ifcSetsOf"));
  expect(stamps(undone)).toEqual(stamps(model));
  expect(stamps(renamed)).not.toEqual(stamps(model));
  const redone = await submit({ type: "undo", revision: undone.revision });
  expect(carrying(redone, "Qto_A").partition?.level).toBe("Ground floor");
  expect(written(redone)).toEqual(ALL);
  expect(stamps(redone)).toEqual(stamps(renamed));
  // One edited before the rename is still edited after it, its undo and its redo.
  await submit(moveB(redone));
  const second = await submit(rename(redone, "Ground floor", "Entry"));
  const back = await submit({ type: "undo", revision: second.revision });
  const again = await submit({ type: "undo", revision: back.revision });
  for (const m of [second, back, again]) expect(written(m).sets).toEqual(WITHOUT_B);
});

it("a wall put on another level is still an edit, whatever either level is called", () => {
  const model = landed();
  const b = carrying(model, "Qto_B");
  if (!b.partition) throw new Error("no partition");
  const moved: ModelState = { ...model, elements: { ...model.elements, [b.id]: { ...b, partition: { ...b.partition, level: "Level 2" } } as BimElement } };
  const current = (m: ModelState) => keptSetsCurrent(m.elements[b.id] as BimElement, m.elements);
  expect(current(moved)).toBe(false);
  expect(current(run(moved, rename(moved, "Level 2", "Upper")))).toBe(false);
  expect(current(run(moved, rename(moved, "Level 1", "Ground floor")))).toBe(false);
});

it("a rename replayed on a newer model, or merged with an edit, keeps what is still true", () => {
  const model = landed();
  const command = rename(model, "Level 1", "Ground floor");
  const head = { ...run(model, moveB(model)), revision: Object(model.revision + 1) as typeof model.revision };
  const rebased = rebaseCommands(model, head, [command]);
  expect(rebased.conflicts).toEqual([]);
  if (!rebased.rebasedAfter) throw new Error("not rebased");
  expect(written(rebased.rebasedAfter).sets).toEqual(WITHOUT_B);
  // Main renames the level; a branch moves B.
  const main = run(model, command);
  const branch = run(model, moveB(model));
  const at = (m: ModelState) => (id: ElementId) => m.elements[id] ?? null;
  const changed = (m: ModelState) => Object.keys(m.elements).filter((id) => m.elements[id] !== model.elements[id]) as ElementId[];
  const merge = threeWayMerge(at(model), at(main), at(branch), changed(branch), changed(main));
  expect(merge.conflicts).toEqual([]);
  const elements = { ...main.elements };
  for (const w of merge.writes) if (w.record) elements[w.elementId] = w.record;
  expect(elements[carrying(model, "Qto_B").id]?.partition?.level).toBe("Ground floor");
  expect(written({ ...main, elements }).sets).toEqual(WITHOUT_B);
});
