/**
 * @jest-environment node
 *
 * A check on one element is listed wherever a check on the model or a room
 * is. The checklist, the findings and `why` on a rule read the elements a
 * rule can apply to from the rooms, so a beam, a wall, a door or a duct in
 * no room was evaluated when asked about by id and listed nowhere: a failed
 * check that nobody saw. An element in a room was listed, and twice when
 * rules named its class and that class's parent.
 *
 * Fails on main: every test but the two controls and the missing element.
 */
import { CLASS_POINT, dependsOn, graphStats, reliedRules, requirementById, requirementsAt, requirementsOf, why, type BimElement, type ModelState, type Requirement } from "../src";
import { bindModelPacks, contribute, definePack, PackSet } from "../src/packs";
import { FindingLedger } from "../src/findings/api";
import { floor, run } from "./g7-fixtures";

const ID = "element-checks-are-listed";

const PACK = definePack({ id: "ze", name: "Element check test classes", version: "1.0.0", kernel: "^1.4.0" }, [
  contribute(CLASS_POINT, [
    { id: "ze.member", label: "Test members", discipline: "general" },
    { id: "ze.beam", label: "Test beams", parent: "ze.member", discipline: "general", recognize: { elementKinds: ["beam"] } },
    { id: "ze.wall", label: "Test walls", discipline: "general", recognize: { elementKinds: ["wall"] } },
    { id: "ze.door", label: "Test doors", discipline: "general", recognize: { elementKinds: ["opening"] } },
    { id: "ze.device", label: "Test devices", discipline: "general" },
    { id: "ze.sensor", label: "Test sensors", parent: "ze.device", discipline: "general" },
  ]),
]);

beforeAll(() => bindModelPacks(ID, PackSet.create([PACK])));

const base = { version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "Z1", discipline: "structure" as const } };
const beam = (id: string, y: number) => ({ ...base, id, kind: "beam", levelId: "L1", start: { x: 0, y }, end: { x: 4000, y }, width: 89, depth: 235, mark: id }) as unknown as BimElement;
const door = (id: string) => ({ ...base, id, kind: "opening", openingType: "door", hostId: "W-14", position: { x: 5500, y: 2000 }, offset: 1500, width: 900, height: 2100, sillHeight: 0 }) as unknown as BimElement;
const duct = (id: string) => ({ ...base, id, kind: "run_segment", domain: "duct", systemId: "SYS", levelId: "L1", start: { x: -9000, y: 0, z: 2700 }, end: { x: -6000, y: 0, z: 2700 }, size: { shape: "round", diameterMm: 200 }, links: {}, branches: [], flow: 0 }) as unknown as BimElement;
/** A part in Room 104, where the rooms already listed it. */
const sensor = (id: string, x = 13000) => ({ version: 1, authoredRev: {}, id, kind: "part", typeId: "pt-sensor", levelId: "L1", position: { x, y: 4000 }, offsetMm: 0, rotationDeg: 0, mark: id, values: {}, classId: "ze.sensor" }) as unknown as BimElement;

function model(...extra: BimElement[]): ModelState {
  const m = floor(ID);
  return { ...m, elements: { ...m.elements, ...Object.fromEntries([beam("B-1", 0), beam("B-2", 1000), door("D-1"), duct("DU-1"), sensor("SN-1"), ...extra].map((e) => [e.id, e])) } };
}

type Anchor = { readonly kind: "model" | "space" | "element"; readonly id: string | null };

/** A rule that a recorded ratio is at most 1, on an anchor kind, for the classes and the anchors given. */
function rule(m: ModelState, ruleId: string, kind: Anchor["kind"], on: { readonly classes?: readonly string[]; readonly ids?: readonly string[] } = {}): ModelState {
  return run(m, {
    type: "add_local_rule",
    rule: {
      ruleId, title: `Ratio check ${ruleId}`, summary: "The recorded ratio is at most one (synthetic test rule).", discipline: "structure",
      citation: { instrument: "Synthetic Member Standard", edition: "2026", section: "1" },
      applies: on.classes ? { classes: on.classes } : {},
      ...(on.ids ? { appliesAt: { anchors: on.ids.map((id) => ({ kind, id })) } } : {}),
      reads: ["determination.ratio"], parameters: { limit: { value: 1, unit: "1" } },
      produces: [{ key: ruleId, anchor: kind, value: "{param.limit}", unit: "1", compare: "at_most", delivered: "determination.ratio" }],
      verification: { status: "proposed" },
    },
  });
}

function ratio(m: ModelState, subject: Anchor, value: number): ModelState {
  return run(m, {
    type: "record_determination", determinationId: `ratio-${subject.id ?? "model"}`, subject: subject.id === null ? { kind: "model" } : { kind: subject.kind, id: subject.id },
    key: "ratio", value, unit: "1", reasoning: "Synthetic test calculation.", decidedBy: "K. Example", confidence: "high",
  });
}

const listed = (m: ModelState, ruleId: string) => requirementsOf(m).filter((r) => r.ruleId === ruleId).map((r) => [r.anchor.id, r.fulfilment.state]);
const findingsFrom = (ledger: FindingLedger, ruleId: string) => ledger.findings().filter((f) => f.source.id === `local:${ruleId}`).map((f) => [f.subjects[0], f.severity]);
function inFindings(m: ModelState, ruleId: string) {
  const ledger = new FindingLedger();
  ledger.open(m);
  return findingsFrom(ledger, ruleId);
}
const inWhy = (m: ModelState, ruleId: string) => why(m, { kind: "rule", id: ruleId }).items.filter((i) => i.node.kind === "requirement").map((i) => i.node.id);

describe("a check on an element in no room is listed", () => {
  it("control: a failed check on the model and on a room is in the checklist, the findings and why", () => {
    const m = ratio(ratio(rule(rule(model(), "on-model", "model"), "on-room", "space", { ids: ["S101"] }), { kind: "model", id: null }, 1.4), { kind: "space", id: "S101" }, 1.4);
    expect(listed(m, "on-model")).toEqual([[null, "not_met"]]);
    expect(listed(m, "on-room")).toEqual([["S101", "not_met"]]);
    expect(inFindings(m, "on-room")).toEqual([["S101", "blocking"]]);
    expect(inWhy(m, "on-room")).toEqual(["local:on-room:on-room:S101"]);
  });

  it.each([
    ["beam", "B-1", "ze.beam"],
    ["wall", "W-13", "ze.wall"],
    ["door", "D-1", "ze.door"],
    ["duct", "DU-1", "mep.duct"],
  ])("a failed check on one %s is in the checklist, the findings, why and what depends on the rule", (_what, id, classId) => {
    const m = ratio(rule(model(), "one", "element", { classes: [classId], ids: [id] }), { kind: "element", id }, 1.4);
    const reqId = `local:one:one:${id}`;
    expect(requirementById(m, reqId)?.fulfilment.state).toBe("not_met");
    expect(listed(m, "one")).toEqual([[id, "not_met"]]);
    expect(inFindings(m, "one")).toEqual([[id, "blocking"]]);
    expect(inWhy(m, "one")).toEqual([reqId]);
    expect(dependsOn(m, { kind: "rule", id: "one" }).items.map((i) => i.node.id)).toEqual([reqId]);
    expect(reliedRules(m, [id]).map((r) => r.ruleId)).toContain("one");
  });

  it("a rule on a whole class lists every instance: met, not met and with nothing recorded", () => {
    const m = ratio(ratio(rule(model(beam("B-3", 1500)), "all", "element", { classes: ["ze.member"] }), { kind: "element", id: "B-1" }, 0.8), { kind: "element", id: "B-2" }, 1.4);
    expect(listed(m, "all")).toEqual([["B-1", "met"], ["B-2", "not_met"], ["B-3", "open"]]);
    expect(inFindings(m, "all")).toEqual([["B-2", "blocking"], ["B-3", "warning"]]);
  });
});

describe("an element is listed once, and only while it is there", () => {
  it("control: a check on an element in a room was listed, and still is", () => {
    const m = ratio(rule(model(), "sensors", "element", { classes: ["ze.sensor"] }), { kind: "element", id: "SN-1" }, 1.4);
    expect(listed(m, "sensors")).toEqual([["SN-1", "not_met"]]);
  });

  it("an element whose class and parent class both have rules is listed once for each rule", () => {
    const m = rule(rule(rule(model(), "sensors", "element", { classes: ["ze.sensor"] }), "devices", "element", { classes: ["ze.device"] }), "named", "element", { classes: ["ze.device"], ids: ["SN-1"] });
    const ids = requirementsOf(m).map((r) => r.id);
    expect(ids.filter((id) => id.endsWith(":SN-1")).sort()).toEqual(["local:devices:devices:SN-1", "local:named:named:SN-1", "local:sensors:sensors:SN-1"]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("a deleted element leaves the checklist and the findings, and a new one joins them", () => {
    const m0 = ratio(rule(model(), "all", "element", { classes: ["ze.beam"] }), { kind: "element", id: "B-1" }, 1.4);
    const ledger = new FindingLedger();
    ledger.open(m0);
    expect(findingsFrom(ledger, "all")).toEqual([["B-1", "blocking"], ["B-2", "warning"]]);
    expect(listed(m0, "all").map(([id]) => id)).toEqual(["B-1", "B-2"]);
    const m1 = run(m0, { type: "delete_elements", ids: ["B-1"], policy: "disconnect" });
    expect(listed(m1, "all")).toEqual([["B-2", "open"]]);
    ledger.apply(m1, ["B-1"]);
    expect(findingsFrom(ledger, "all")).toEqual([["B-2", "warning"]]);
    const added = beam("B-3", 1500);
    const m2: ModelState = { ...m1, elements: { ...m1.elements, [added.id]: added } };
    expect(listed(m2, "all")).toEqual([["B-2", "open"], ["B-3", "open"]]);
  });

  it("a rule that names an element that isn't there lists nothing", () => {
    const m = rule(model(), "gone", "element", { classes: ["ze.beam"], ids: ["B-9"] });
    expect(listed(m, "gone")).toEqual([]);
  });

  it("a person's check on an element stays listed as withdrawn when its rule is deleted, as a room's does", () => {
    let m = ratio(rule(rule(model(), "one", "element", { classes: ["ze.beam"], ids: ["B-1"] }), "room", "space", { ids: ["S101"] }), { kind: "element", id: "B-1" }, 0.5);
    for (const requirementId of ["local:one:one:B-1", "local:room:room:S101"]) m = run(m, { type: "set_requirement_state", requirementId, status: "verified", by: "K. Example" });
    m = run(m, { type: "delete_local_rules", ruleIds: ["one", "room"] });
    const withdrawn = (r: Requirement) => r.status === "withdrawn";
    expect(requirementsOf(m).filter(withdrawn).map((r) => r.anchor.id).sort()).toEqual(["B-1", "S101"]);
  });
});

describe("the cost of listing them", () => {
  it("a rule that names one element runs at that element only, never at every instance of its class", () => {
    const m = rule(model(...Array.from({ length: 300 }, (_, i) => beam(`BX-${i}`, i))), "one", "element", { classes: ["ze.beam"], ids: ["BX-7"] });
    expect(listed(m, "one").map(([id]) => id)).toEqual(["BX-7"]);
    expect(graphStats(m).ruleRuns).toBe(1);
  });

  it("an edit to one element re-runs its own check only", () => {
    const m0 = rule(model(...Array.from({ length: 300 }, (_, i) => beam(`BX-${i}`, i))), "all", "element", { classes: ["ze.beam"] });
    expect(requirementsOf(m0)).toHaveLength(302);
    const before = graphStats(m0).ruleRuns;
    const m1 = ratio(m0, { kind: "element", id: "BX-7" }, 1.4);
    expect(requirementsOf(m1).filter((r) => r.fulfilment.state === "not_met").map((r) => r.anchor.id)).toEqual(["BX-7"]);
    expect(graphStats(m1).ruleRuns - before).toBe(1);
    expect(requirementsAt(m1, { kind: "element", id: "BX-7" })).toHaveLength(1);
  });
});
