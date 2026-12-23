/**
 * @jest-environment node
 *
 * The chain report names a part type that a step saves although another step made it (idea 238, first step).
 * The story it comes from: a later step re-saved a door operator type the fit-out step had made, to give it a
 * power connector, and every placed operator changed at once with no word from the engine.
 */
import { asRevision, commandSchema, DEFAULT_SETTINGS, executeCommand, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { rewriteLine, TypeOwners } from "../type-owners";

function run(m: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  const r = executeCommand(m, commandSchema.parse(command));
  if (r.ok === false) throw new Error(`${command.type} failed: ${r.error.code} ${r.error.message}`);
  return { ...r.model, revision: asRevision(m.revision + 1) };
}

const OPERATOR: PartTypeDefinition = {
  familyName: "Door operator",
  typeName: "Low-energy operator",
  typeMark: "DO-1",
  category: "generic",
  geometry: [{ kind: "box", center: [0, 0, 50], size: [600, 120, 100] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [600, 120] }],
  connectors: [],
  typeParams: [],
  instanceParams: [],
  typeValues: {},
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "1.0.0" },
};

const POWERED: PartTypeDefinition = {
  ...OPERATOR,
  connectors: [{ id: "pwr", label: "Power", domain: "electrical", systemKind: "power", shape: "none", position: [0, 0, 100], direction: [0, 0, 1] }],
};

/** Run one "step" (a list of commands) and let the owners see what it did. */
function step(owners: TypeOwners, name: string, m: ModelState, commands: (Record<string, unknown> & { type: string })[], pass = 1): ModelState {
  let after = m;
  for (const c of commands) after = run(after, c);
  owners.observe(name, pass, m.elements, after.elements);
  return after;
}

const empty = (): ModelState => ({ modelId: "type-owners", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });

describe("chain part type owners", () => {
  it("names the step that made a type", () => {
    const owners = new TypeOwners();
    step(owners, "10-fitout.ts", empty(), [{ type: "save_part_types", types: [{ typeId: "do-1", definition: OPERATOR }] }]);
    expect(owners.ownerOf("do-1")).toBe("10-fitout.ts");
    expect(owners.rewrites).toEqual([]);
  });

  it("reports a different step that saves the type, once, with both names", () => {
    const owners = new TypeOwners();
    let m = step(owners, "10-fitout.ts", empty(), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "save_part_types", types: [{ typeId: "do-1", definition: OPERATOR }] },
      { type: "place_part", partId: "op-1", typeId: "do-1", levelId: "L1", position: { x: 0, y: 0 }, mark: "DO-1" },
    ]);
    m = step(owners, "12-access.ts", m, [{ type: "save_part_types", types: [{ typeId: "do-1", definition: POWERED }] }]);
    expect(owners.rewrites).toEqual([{ typeId: "do-1", owner: "10-fitout.ts", by: "12-access.ts", change: "saved", pass: 1 }]);
    expect(rewriteLine(owners.rewrites[0]!)).toBe("part type do-1: made by 10-fitout.ts, saved by 12-access.ts");
    expect(owners.ownerOf("do-1")).toBe("10-fitout.ts");
    expect(m.elements["do-1"]).toBeDefined();
  });

  it("says nothing when the step that made a type saves it again", () => {
    const owners = new TypeOwners();
    const m = step(owners, "10-fitout.ts", empty(), [{ type: "save_part_types", types: [{ typeId: "do-1", definition: OPERATOR }] }]);
    step(owners, "10-fitout.ts", m, [{ type: "save_part_types", types: [{ typeId: "do-1", definition: POWERED }] }], 2);
    expect(owners.rewrites).toEqual([]);
  });

  it("says nothing when another step leaves the type as it is", () => {
    const owners = new TypeOwners();
    const m = step(owners, "10-fitout.ts", empty(), [{ type: "save_part_types", types: [{ typeId: "do-1", definition: OPERATOR }] }]);
    step(owners, "13-electrical.ts", m, [{ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 }]);
    expect(owners.rewrites).toEqual([]);
  });

  it("reports a different step that deletes the type", () => {
    const owners = new TypeOwners();
    const before = step(owners, "10-fitout.ts", empty(), [{ type: "save_part_types", types: [{ typeId: "do-1", definition: OPERATOR }] }]);
    const { ["do-1"]: _gone, ...rest } = before.elements;
    owners.observe("14-cleanup.ts", 2, before.elements, rest);
    expect(owners.rewrites.map(rewriteLine)).toEqual(["part type do-1: made by 10-fitout.ts, deleted by 14-cleanup.ts (pass 2)"]);
  });

  it("does not mistake storage metadata or property order for a type rewrite", () => {
    const owners = new TypeOwners();
    const m = step(owners, "10-fitout.ts", empty(), [{ type: "save_part_types", types: [{ typeId: "do-1", definition: OPERATOR }] }]);
    const prior = m.elements["do-1"]!;
    const reversed = Object.fromEntries(Object.entries(prior).reverse());
    owners.observe("12-access.ts", 1, m.elements, { ...m.elements, "do-1": {
      ...reversed, kind: "part_type", version: 10, authoredRev: { type: 7 },
    } });
    expect(owners.rewrites).toEqual([]);
  });

  it("reports a different step that recreates the same published type id", () => {
    const owners = new TypeOwners();
    const first = step(owners, "10-fitout.ts", empty(), [{ type: "save_part_types", types: [{ typeId: "do-1", definition: OPERATOR }] }]);
    const { ["do-1"]: _gone, ...rest } = first.elements;
    owners.observe("10-fitout.ts", 1, first.elements, rest);
    step(owners, "12-access.ts", { ...first, elements: rest }, [{ type: "save_part_types", types: [{ typeId: "do-1", definition: POWERED }] }]);
    expect(owners.rewrites).toEqual([{ typeId: "do-1", owner: "10-fitout.ts", by: "12-access.ts", change: "saved", pass: 1 }]);
  });
});
