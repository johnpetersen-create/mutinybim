/**
 * @jest-environment node
 *
 * MutinyBench request CS-04: `bim_query_elements` with `why: true` named the
 * requirements on a room in words only, so the agent guessed the id to
 * override and every guess was refused. Each requirement the answer names
 * now carries its id, and a rule's record (listed as "rule:<ruleId>")
 * answers with the requirements its rule makes.
 *
 * Fails on main: both tests.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { agentWhy } from "@permitzip/bim-mcp";

const REQ = "local:firm.exit_count:arch.exit_count:S1";

function model(): ModelState {
  const outline = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }];
  const els = [
    { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 },
    { id: "S1", version: 1, authoredRev: {}, kind: "space", name: "Open office", number: "101", levelId: "L1", bounds: { kind: "outline", outline }, origin: { kind: "drawn" }, use: { libraryId: "test", useId: "office" }, occupants: 4 },
  ] as unknown as BimElement[];
  const m: ModelState = { modelId: "mcp-why-requirement-ids", revision: 1 as Revision, elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
  const rule: Command = {
    type: "add_local_rule",
    rule: { ruleId: "firm.exit_count", title: "Exits from the open office", summary: "The open office keeps the set number of exits (synthetic test rule).", discipline: "architecture", citation: { instrument: "Synthetic Egress Standard", edition: "2026", section: "2.1" }, applies: {}, appliesAt: { anchors: [{ kind: "space", id: "S1" }] }, reads: [], parameters: { n: { value: 1, unit: "count" } }, produces: [{ key: "arch.exit_count", anchor: "space", value: "{param.n}", unit: "count", compare: "at_least" }], verification: { status: "draft" } },
  } as Command;
  const r = withUpgradePolicy(() => true, () => executeCommand(m, rule));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

describe("bim_query_elements why: requirement ids", () => {
  it("each requirement named on a room carries its id", () => {
    const why = agentWhy(model(), ["S1"]);
    expect(why.S1?.items.flatMap((i) => (i.requirement_id ? [i.requirement_id] : []))).toEqual([REQ]);
  });

  it("a rule's record answers with the requirements its rule makes", () => {
    const why = agentWhy(model(), ["rule:firm.exit_count"]);
    expect(why["rule:firm.exit_count"]?.items.flatMap((i) => (i.requirement_id ? [i.requirement_id] : []))).toEqual([REQ]);
  });
});

it("reports direct manual citations only on the anchored part and space in the edited snapshot (#1146)", () => {
  const base = model();
  const part = (id: string) => ({ id, kind: "part", version: 1, authoredRev: {}, typeId: "pt", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, values: {}, mark: id }) as BimElement;
  const before = { ...base, elements: { ...base.elements, P1: part("P1"), P2: part("P2") } };
  const add = (m: ModelState, status: "unverified" | "invalidated") => {
    const result = withUpgradePolicy(() => true, () => executeCommand(m, {
      type: "add_local_rule",
      rule: {
        ruleId: status, title: "Load review", summary: "Check actual demand.", discipline: "electrical",
        citation: { instrument: "Synthetic Code", edition: "2020", section: "2.3" },
        appliesAt: { anchors: [{ kind: "element", id: "P1" }, { kind: "space", id: "S1" }] },
        reads: [], produces: [], manual: true, verification: { status },
      },
    } as Command));
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  };
  const after = add(add(before, "invalidated"), "unverified");
  const answers = agentWhy(after, ["P1", "P2", "S1"]);
  expect(answers.P1?.items).toEqual([{ what: "Synthetic Code 2020 2.3: Load review", because: "The project record marks this manual reference unverified. This query does not verify the edition or assess compliance." }]);
  expect(answers.S1?.items).toContainEqual(answers.P1?.items[0]);
  expect(answers.P2?.items).toEqual([]);
  expect(agentWhy(before, ["P1"]).P1?.items).toEqual([]);
});

function citeOffice(m: ModelState, ruleId: string, stages?: readonly string[]): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(m, {
    type: "add_local_rule",
    rule: {
      ruleId, title: "Office review", summary: "Check the office layout.", discipline: "architecture",
      citation: { instrument: "A Code", edition: "2026", section: ruleId },
      appliesAt: { anchors: [{ kind: "space", id: "S1" }], ...(stages ? { stages } : {}) },
      reads: [], produces: [], manual: true, verification: { status: "verified" },
    },
  } as Command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

it("keeps the actionable requirement id when five direct citations sort ahead of its title", () => {
  let m = model();
  const original = agentWhy(m, ["S1"]).S1!;
  for (let i = 1; i <= 5; i++) m = citeOffice(m, `office.${i}`);
  const answer = agentWhy(m, ["S1"]).S1!;
  expect(answer.items.map((item) => item.requirement_id)).toContain(REQ);
  expect(answer.items).toHaveLength(5);
  expect(answer.more).toBe(original.items.length + original.more);
  expect(answer.items).toContainEqual({ what: "A Code 2026 office.1: Office review", because: "The project record marks this manual reference verified. This query does not verify the edition or assess compliance." });
});

it("shows a permit-only citation at permit and keeps it out of the earlier snapshot", () => {
  const before = citeOffice(model(), "office.permit", ["permit"]);
  const result = withUpgradePolicy(() => true, () => executeCommand(before, {
    type: "set_stage_plan", stageSetId: "default", stageSetVersion: "1", currentStageId: "permit",
  }));
  if (!result.ok) throw new Error(result.error.message);
  const citation = { what: "A Code 2026 office.permit: Office review", because: "The project record marks this manual reference verified. This query does not verify the edition or assess compliance." };
  expect(agentWhy(result.model, ["S1"]).S1?.items).toContainEqual(citation);
  const earlier = agentWhy(before, ["S1"]).S1!;
  expect(earlier.items).not.toContainEqual(citation);
  expect(earlier.items.map((item) => item.requirement_id)).toContain(REQ);
});

it("distinguishes local amendments and attributes verification to the manual record", () => {
  const add = (m: ModelState, version: string) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(m, {
      type: "add_local_rule",
      rule: {
        ruleId: `study.${version}`, title: "Opening width", summary: "Review width.", discipline: "architecture",
        citation: {
          instrument: "Synthetic Code", edition: "2020", section: "2.3", jurisdiction: "Example County",
          adoptedAs: "Ordinance 7", amendment: { id: "W", version },
        },
        appliesAt: { anchors: [{ kind: "space", id: "S1" }] },
        reads: [], produces: [], manual: true, verification: { status: "verified", by: "Example author" },
      },
    } as Command));
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  };
  const answers = agentWhy(add(add(model(), "a"), "b"), ["S1"]);
  const refs = answers.S1!.items.filter((i) => i.what.includes("Opening width"));
  expect(refs).toEqual(["a", "b"].map((version) => ({
    what: `Synthetic Code 2020 2.3 (Example County, Ordinance 7, amendment W version ${version}): Opening width`,
    because: "The project record marks this manual reference verified. This query does not verify the edition or assess compliance.",
  })));
});
