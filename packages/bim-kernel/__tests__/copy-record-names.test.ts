/**
 * @jest-environment node
 *
 * What the Copies screen calls the records a copy changed: by mark or name, and "(deleted)" with the name it had for
 * one the copy removed.
 */
import { acceptBack, acceptBackRefusal, changedRecordNames, lineageLookup, newRecordsNeeded, type Lineage } from "../src/lineages";
import { box, modelWith } from "./a13b-fixtures";
import { Log, twoLevels } from "./a13a-fixtures";
import { asElementId, disciplineSetupId, installModelSetupHost, withUpgradePolicy, type ElementId } from "../src";

it("names changed and deleted records", () => {
  const m = new Log(modelWith(box("W", 0, 0, 6000, 4000), "copy-names"));
  m.ok({ type: "create_level", levelId: "L8", name: "Roof deck", elevationMm: 20_000 });
  m.ok({ type: "create_level", levelId: "L9", name: "Penthouse", elevationMm: 24_000 });
  const anchor = m.head.revision;
  const from = m.log.length;
  m.ok({ type: "update_level", levelId: "L8", name: "Upper roof" });
  m.ok({ type: "delete_elements", ids: ["L9"], policy: "refuse" });
  const child = { lineageId: "shop", head: m.head, changes: m.log.slice(from) };
  expect(changedRecordNames(child, anchor, ["L8", "L9"])).toEqual({ L8: "Upper roof", L9: "Penthouse (deleted)" });
});

it("uses the last name before a removal and falls back to an id on older copies", () => {
  const m = twoLevels();
  const anchor = m.head.revision;
  const rename = m.ok({ type: "update_level", levelId: "L2", name: "Upper gallery" });
  const remove = m.ok({ type: "delete_elements", ids: ["L2"], policy: "refuse" });
  // A hard removal leaves no tombstone at the head.
  const elements = { ...m.head.elements };
  delete elements.L2;
  const removed = { ...remove, elements: [], removedIds: [asElementId("L2")] };
  const child = { lineageId: "shop", head: { ...m.head, elements }, changes: [removed, rename] };
  expect(changedRecordNames(child, anchor, ["L2"])).toEqual({ L2: "Upper gallery (deleted)" });
  const { before: _before, ...older } = removed;
  expect(changedRecordNames({ ...child, changes: [older] }, rename.revision, ["L2"])).toEqual({ L2: "L2 (deleted)" });
});

it("identifies the exact choice when two records share their displayed name", () => {
  const model = twoLevels().head;
  const [first, second, owner] = [asElementId("L1"), asElementId("L2"), asElementId("W")] as const;
  const named = (id: ElementId) => {
    const record = model.elements[id];
    return record?.kind === "level" ? { ...record, name: "Deck" } : null;
  };
  const changedOnChild = new Set([first, second, owner]);
  const sides = { base: named, target: named, child: named, chosen: new Set([owner]), changedOnChild, targetName: "Design" };
  expect(acceptBackRefusal([{ elementId: owner, kind: "deleted_on_branch", dependentIds: [second], words: "" }], sides)).toContain("Pick Deck · L2 as well");
  expect(newRecordsNeeded(owner, [first], named, changedOnChild)).toContain("Pick Deck · L1 as well");
});

it("points to the discipline on the copy instead of asking the designer to create it again", () => {
  const uninstall = installModelSetupHost(() => [], { resolveSettingsPins: true });
  try {
    const m = twoLevels();
    const target = { lineageId: "design", head: m.head, changes: [] };
    const design: Lineage = {
      id: "design", name: "Design", parent: null, role: "design_record", returnPolicy: "never", state: "open",
      createdBy: { provider: "unsigned", subject: "avery", kind: "person" }, createdAt: "2026-12-01T00:00:00.000Z",
    };
    const shop: Lineage = { ...design, id: "shop", parent: { lineageId: "design", revision: m.head.revision }, role: "shop", returnPolicy: "merge" };
    const lookup = lineageLookup([design, shop]);
    const discipline = "firm:low_voltage";
    const pin = m.ok({ type: "pin_firm_discipline", discipline: { id: discipline, label: "Low voltage", display: { colour: "#7c3aed" } } });
    const plan = m.ok({ type: "create_view", viewId: "v", name: "Plan v", viewType: "floor_plan", props: { level: "L1", scale: 48, discipline } });
    const child = { lineageId: "shop", head: m.head, changes: [pin, plan] };
    const accept = (recordIds: string[]) => withUpgradePolicy(() => true, () => acceptBack({ lookup, target, child, recordIds }));
    expect(() => accept(["v"])).toThrow("Pick Low voltage discipline as well");
    expect(accept(["v", disciplineSetupId(discipline)])).toMatchObject({ ok: true, landing: { ok: true } });
  } finally {
    uninstall();
  }
});
