/**
 * @jest-environment node
 *
 * #5, trade-neutral half: a phase inserted before phases that already hold
 * work tells the person that views of it won't draw that work, and an add-on
 * row on `EXISTING_CONDITIONS_POINT` puts the records it names in the first
 * phase. No trade here: a test pack names a zone purpose.
 */
import { DEFAULT_SETTINGS, EXISTING_CONDITIONS_POINT, ZONE_PURPOSE_POINT, executeCommand, existingConditionsRowProblems, organizationOf, phaseCreatedOf, withUpgradePolicy, type BimElement, type Command, type ExecuteOk, type ModelState, type Revision } from "../src";
import { PackSet, contribute, definePack, withPackSet } from "../src/packs";

const zz = definePack({ id: "zz", name: "Test pack", version: "1.0.0", kernel: "^1.0.0" }, [
  contribute(ZONE_PURPOSE_POINT, [{ id: "zz.lot", label: "Lot" }, { id: "zz.yard", label: "Yard" }]),
  contribute(EXISTING_CONDITIONS_POINT, [{ id: "zz.lots", label: "Lots", kind: "zone", field: "purpose", values: ["zz.lot"] }]),
]);
const SET = PackSet.create([zz]);

let m: ModelState;
function run(command: unknown): ExecuteOk {
  const r = withPackSet(SET, () => withUpgradePolicy(() => true, () => executeCommand(m, command as Command)));
  if (!r.ok) throw new Error(`${(command as Command).type}: ${r.error.message}`);
  m = r.model;
  return r;
}
const zone = (zoneId: string, purpose: string) => run({ type: "create_zone", zoneId, name: zoneId, purpose, outline: { levelId: "L1", outline: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }] } });
const createdIn = (id: string) => phaseCreatedOf(organizationOf(m), m.elements[id] as BimElement);

beforeEach(() => {
  m = { modelId: "phase-warning", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
});

describe("existing conditions rows", () => {
  it("a matching record goes to the first phase; another value of the same field does not", () => {
    zone("lot-1", "zz.lot");
    zone("yard-1", "zz.yard");
    expect(createdIn("lot-1")).toBe("phase-existing");
    expect(createdIn("yard-1")).toBe("phase-new");
  });

  it("follows the first phase in order, whatever it is called", () => {
    run({ type: "create_phase", phaseId: "ph-survey", name: "Survey", after: null });
    zone("lot-1", "zz.lot");
    expect(createdIn("lot-1")).toBe("ph-survey");
  });

  it("a phase set afterwards wins over the first-phase default", () => {
    zone("lot-1", "zz.lot");
    run({ type: "set_element_phases", ids: ["lot-1"], phaseCreated: "phase-new" });
    expect(createdIn("lot-1")).toBe("phase-new");
  });

  it("the conformance check names an empty row", () => {
    expect(existingConditionsRowProblems({ id: "zz.bad", label: " ", kind: "", field: "purpose", values: [] })).toEqual([
      "existing-conditions row zz.bad has no label",
      "existing-conditions row zz.bad names no element kind",
      "existing-conditions row zz.bad needs one or more values",
    ]);
  });
});

describe("a phase placed before phases holding work says so", () => {
  it("one element: singular words", () => {
    zone("yard-1", "zz.yard");
    const r = run({ type: "create_phase", phaseId: "ph-1", name: "Phase 1", after: "phase-existing" });
    expect(r.summary).toEqual([
      '"Phase 1" comes before phases that already hold an element ("New construction": 1), so a view set to "Phase 1" won\'t draw it: it doesn\'t exist yet in that phase. If any of them already exist (a parcel, existing ground, existing walls), create them in "Existing" instead: set_element_phases with phaseCreated "phase-existing".',
    ]);
  });

  it("first in order: there is no earlier phase to move work to, so it says to add one", () => {
    zone("yard-1", "zz.yard");
    const r = run({ type: "create_phase", phaseId: "ph-0", name: "Pre-construction", after: null });
    expect(r.summary?.[0]).toMatch(/put a phase before it for them\.$/);
    expect(r.summary?.[0]).toMatch(/^"Pre-construction" comes before phases that already hold an element \("New construction": 1\)/);
  });

  it("an empty model: nothing to say", () => {
    expect(run({ type: "create_phase", phaseId: "ph-1", name: "Phase 1", after: "phase-existing" }).summary ?? []).toEqual([]);
  });

  it("update_phase moving a phase earlier reports only the phases it newly comes before", () => {
    run({ type: "create_phase", phaseId: "ph-2", name: "Phase 2" });
    zone("yard-1", "zz.yard");
    run({ type: "set_element_phases", ids: ["yard-1"], phaseCreated: "ph-2" });
    zone("yard-2", "zz.yard");
    // Phase 2 is last; New construction (yard-2) comes before it. Moving it after Existing puts it before New construction.
    const moved = run({ type: "update_phase", phaseId: "ph-2", after: "phase-existing" });
    expect(moved.summary?.[0]).toMatch(/^"Phase 2" comes before phases that already hold an element \("New construction": 1\)/);
    // Renaming in place, or moving later, says nothing.
    expect(run({ type: "update_phase", phaseId: "ph-2", name: "Phase Two" }).summary ?? []).toEqual([]);
    expect(run({ type: "update_phase", phaseId: "ph-2", after: "phase-new" }).summary ?? []).toEqual([]);
  });
});
