/**
 * @jest-environment node
 *
 * A merge reads catalog names with the rows `delete_catalog_entry` uses. A feeder type, connection type, load template or
 * photometric profile isn't removed from under something the other side made with it, and its removal
 * lands no earlier than the change that lets it go.
 *
 * Fails on the previous code: a merge knew project materials and layer sets only, and left the name pointing at nothing.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, catalogElementId, mergeDependencies, planBranchMergeInto, threeWayMerge, type BimElement, type ElementAt, type ElementId } from "../src/index";

beforeAll(() => {
  installFirstPartyAddOns();
});

// Minimal records: the merge reads ids, references and content.
const record = (id: string, kind: string, fields: object, version = 1) =>
  ({ id, kind, version, authoredRev: {}, partition: { level: "*", zone: "*", discipline: "electrical" }, ...fields }) as unknown as BimElement;
const entry = (type: string, name: string, fields: object) => record(catalogElementId(type, name), "service_catalog", { trade: "general", entry: { type, ...fields } });
const at = (...records: readonly BimElement[]): ElementAt => {
  const byId = new Map(records.map((r) => [r.id, r] as const));
  return (id: ElementId) => byId.get(id) ?? null;
};

interface Case {
  readonly of: BimElement;
  /** The same record, naming the catalog record or not. */
  readonly user: (names: boolean, version?: number) => BimElement;
}
const CASES: readonly (readonly [string, () => Case])[] = [
  ["a device's connection type", () => ({
    of: entry("connection_type", "E.05", { designator: "E.05" }),
    user: (names, v) => record("d1", "part", { mark: "D-1", values: names ? { connection_type: "e.05" } : {} }, v),
  })],
  ["a load point's connection type", () => ({
    of: entry("connection_type", "E.05", { designator: "E.05" }),
    user: (names, v) => record("lp", "load_point", { mark: "K-3", connectionType: names ? "E.05" : "E.06" }, v),
  })],
  ["a load point's template", () => ({
    of: entry("load_template", "rtu", { key: "rtu", name: "Rooftop unit" }),
    user: (names, v) => record("lp", "load_point", { mark: "K-3", connectionType: "E.06", ...(names ? { templateKey: "rtu" } : {}) }, v),
  })],
  ["a feeder's type", () => ({
    of: entry("feeder_type", "F1", { mark: "F1" }),
    user: (names, v) => record("link", "service_link", { role: "feeder", source: { elementId: "p1", positions: [] }, members: [], realizedBy: [], design: { electrical: names ? { feederType: "F1" } : {} } }, v),
  })],
  ["a luminaire's photometric profile", () => ({
    of: entry("photometric_profile", "Downlight", { name: "Downlight" }),
    user: (names, v) => record("lum", "part", { mark: "L-1", values: names ? { "electrical.photometric_profile": "Downlight" } : {} }, v),
  })],
];

describe.each(CASES)("a merge and %s", (_what, make) => {
  it("keeps the record the branch removed while Main newly names it", () => {
    const { of, user } = make();
    const merged = threeWayMerge(at(of, user(false)), at(of, user(true, 2)), at(user(false)), [of.id], [user(true).id]);
    expect(merged.writes).toEqual([]);
    expect(merged.conflicts).toMatchObject([{ elementId: of.id, kind: "deleted_on_branch", dependentIds: [user(true).id] }]);
  });

  it("stops a change that names a record the receiving side removed, and lets it by once it names another", () => {
    const { of, user } = make();
    const into = (source: BimElement) => planBranchMergeInto({ base: at(of), target: at(), source: at(of, source), changedOnSource: [source.id], changedOnTarget: [of.id] });
    expect(into(user(true)).creates).toEqual([]);
    expect(into(user(true)).conflicts).toMatchObject([{ elementId: user(true).id, kind: "deleted_on_main", dependentIds: [of.id] }]);
    expect(into(user(false)).conflicts).toEqual([]);
  });

  it("lets a change through when the receiving side's own copy already names what it lost", () => {
    const { of, user } = make();
    const merged = threeWayMerge(at(of, user(true)), at(user(true)), at(of, { ...user(true, 2), note: "new" } as unknown as BimElement), [user(true).id], [of.id]);
    expect(merged.conflicts).toEqual([]);
  });

  it("lands a newly named record with its user, but lets an existing record be edited separately", () => {
    const { of, user } = make();
    const next = user(true, 2);
    const changes = new Map<ElementId, BimElement | null>([[next.id, next], [of.id, of]]);
    const deps = (targetOf: ElementAt) => mergeDependencies(changes, { connectionsOf: () => [], targetOf });
    expect(deps(at(user(false))).get(next.id)).toContain(of.id);
    expect(deps(at(user(false), of)).has(next.id)).toBe(false);
    changes.set(next.id, user(false, 2));
    expect(deps(at()).has(next.id)).toBe(false);
  });

  it("removes the record only once what used it has let go", () => {
    const { of, user } = make();
    const deps = (branch: BimElement) => Object.fromEntries(mergeDependencies(new Map<ElementId, BimElement | null>([[branch.id, branch], [of.id, null]]), { connectionsOf: () => [], targetOf: at(of, user(true)) }));
    expect(deps(user(false, 2))).toEqual({ [of.id]: [user(true).id] });
  });
});

it("a merge that removes no catalog record asks no row anything", () => {
  const wall = (version: number) => record("w1", "wall", { mark: "W" }, version);
  expect(threeWayMerge(at(wall(1)), at(wall(1)), at(wall(2)), [asElementId("w1")], []).conflicts).toEqual([]);
});
