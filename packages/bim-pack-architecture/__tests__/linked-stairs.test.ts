/**
 * @jest-environment node
 *
 * Stairs that stayed in a linked model aren't measured by the building-code
 * checks (#1933), and nothing said so. Each linked model now gets one report.
 */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { LintEngine, blockFinding, readLintConfig, type LinkedElement, type LinkedModelIndex, type RuleOverrideMap } from "@permitzip/bim-lint";
import { ARCHITECTURE_PACK, BUILDING_CODE_CHECKS, BUILDING_CODE_UNVERIFIED_RULE, GARAGE_CLEAR_HEIGHT_RULE, STAIR_LANDING_RULE, STAIR_WIDTH_RULE, reviewBuildingCode } from "../src";

const packs = PackSet.create([ARCHITECTURE_PACK]);
const EMPTY: ModelState = { modelId: "m", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const build = (...commands: Command[]) => withPackSet(packs, () => withUpgradePolicy(() => true, () => commands.reduce((model, command) => {
  const result = executeCommand(model, command);
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}, EMPTY)));
const LEVELS: Command[] = [["L1", 0], ["L2", 4570]].map(([levelId, elevationMm]) => ({ type: "create_level", levelId, name: levelId, elevationMm }) as Command);
const two = build(...LEVELS);
const native = build(...LEVELS, {
  type: "create_element", kind: "architecture.stair", elementId: "st", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 0, y: 3080 } }, size: { widthMm: 1100 },
  values: { "architecture.top_level": "L2", "architecture.risers": 26, "architecture.stair_form": "u_shape", "architecture.flight1_risers": 12 },
});
const cameIn = (provenance: object): ModelState => ({ ...native, elements: { ...native.elements, st: { ...native.elements.st!, provenance } as never } });

const el = (globalId: string, name: string, z: number, ifcClass = "IFCSTAIRFLIGHT", kind: LinkedElement["kind"] = "other"): LinkedElement =>
  ({ globalId, name, ifcClass, kind, storey: null, box: [0, 0, z, 1100, 3092, z + 2109] });
const flights = (id: string, z = 0) => [el(`${id}-1`, "Stair:Concrete Pan:1", z), el(`${id}-2`, "Stair:Concrete Pan:2", z + 2109)];
const link = (elements: readonly LinkedElement[], id = "arch", label = "Arch.ifc"): LinkedModelIndex => ({ modelId: `${id}-v1`, linkId: id, label, discipline: "architecture", storeys: [], elements });

function lint(model: ModelState, linked: readonly LinkedModelIndex[], { level, ids, accepted, ...config }: { level?: string; ids?: string[]; accepted?: ReadonlySet<string>; include_linked?: boolean; rule_overrides?: RuleOverrideMap } = {}) {
  const found = withPackSet(packs, () => {
    const engine = new LintEngine();
    engine.build(model, linked);
    return engine.check({ config: readLintConfig({ ruleset: "issue", ...config }), ...(level ? { level } : {}), ...(ids ? { ids } : {}), ...(accepted ? { accepted } : {}) });
  });
  return found.filter((f) => f.linked?.length);
}
const review = (model: ModelState, linked: readonly LinkedModelIndex[], rest: { rules?: string[]; ids?: string[] } = {}) =>
  withPackSet(packs, () => reviewBuildingCode(model, { params: () => ({}), linked, ...rest })).filter((i) => i.linked);
const guids = (rows: readonly { readonly linked?: readonly { readonly globalId: string }[] }[]) => rows.map((r) => r.linked?.map((l) => l.globalId).join(" "));
const END = "Code checks can't measure linked stairs. Check them by hand.";

it("says once per linked model that its stairs weren't checked, and names every flight for an agent", () => {
  const linked = [link([...flights("a"), ...flights("b", 4570), el("slab", "Landing", 2059, "IFCSLAB", "slab")]), link(flights("a"), "west", "West.ifc")];
  const said = { rule: BUILDING_CODE_UNVERIFIED_RULE, elementIds: [], message: `4 linked stair flights in Arch.ifc not checked ("Stair:Concrete Pan:1" and 3 more). ${END}` };
  const found = lint(two, linked);
  expect(found).toHaveLength(2);
  expect(found).toContainEqual(expect.objectContaining({ ...said, severity: "info", at: expect.objectContaining({ level: "L1" }) }));
  expect(guids(found).sort()).toEqual(["a-1 a-2", "a-1 a-2 b-1 b-2"]);
  expect(review(two, linked)).toEqual([expect.objectContaining({ ...said, status: "unverified" }), expect.anything()]);
  // On every level they stand on, and in a model with no levels. Not on an edit or a check of one element.
  expect(lint(two, linked.slice(0, 1), { level: "L2" })).toHaveLength(1);
  expect(lint(EMPTY, linked)).toHaveLength(2);
  expect(lint(native, linked, { ids: ["st"] })).toEqual([]);
});

it("doesn't count a stair and its flights as so many stairs, and keeps to 160 characters", () => {
  const whole = el("w", "Stair 7", 0, "IfcStair", "stair");
  const words = (elements: LinkedElement[], label?: string) => lint(two, [link(elements, "arch", label)])[0]?.message;
  expect(words([whole])).toBe(`1 linked stair in Arch.ifc not checked ("Stair 7"). Code checks can't measure linked stairs. Check it by hand.`);
  expect(words([whole, ...flights("w")])).toBe(`Linked stairs and flights in Arch.ifc not checked ("Stair 7" and others). ${END}`);
  // A host puts the class where the file has no name.
  expect(words([el("n", "IFCSTAIRFLIGHT", 0), el("m", "IFCSTAIRFLIGHT", 0)])).toBe(`2 linked stair flights in Arch.ifc not checked. ${END}`);
  const long = words(Array.from({ length: 12_000 }, (_, i) => el(`f${i}`, "Monolithic ".repeat(30), 0)), "North wing ".repeat(30));
  expect(long).toMatch(/^12000 linked stair flights in North wing .*… not checked \("Mono.*…" and 11999 more\)\. Code checks can't measure linked stairs\. Check them by hand\.$/);
  expect(long?.length).toBeLessThanOrEqual(160);
});

it("names at most 20 stairs of a tower where a report is printed, and still counts them all", () => {
  const tower = [link(Array.from({ length: 300 }, (_, i) => el(`t${i}`, `Assembled Stair:${i}`, i)))];
  const [item] = review(two, tower);
  expect(item?.message).toContain("300 linked stair flights");
  expect(item?.linked).toHaveLength(20);
  const [found] = lint(two, tower);
  expect(blockFinding(found!).ids).toHaveLength(20);
  // The finding itself keeps them all, so its id changes when any of them does.
  expect(found?.linked).toHaveLength(300);
});

it("leaves out a stair that came in as one of ours, in the link and version it came from only", () => {
  const parts = { ifcGlobalId: "a", ifcPartGlobalIds: ["a-1", "a-2"], source: "arch-v1" };
  expect(lint(cameIn({ ...parts, ifcReferenceId: "arch" }), [link(flights("a"))])).toEqual([]);
  expect(guids(lint(cameIn({ ...parts, ifcReferenceId: "arch" }), [link([...flights("a"), ...flights("b")]), link(flights("a"), "other")])).sort()).toEqual(["a-1 a-2", "b-1 b-2"]);
  // The link was updated since: the same ids can be a different stair, which nothing measured.
  const ours = cameIn({ ...parts, ifcReferenceId: "arch" });
  const updated = { ...link(flights("a")), modelId: "arch-v2" };
  expect([lint(ours, [updated]).length, review(ours, [updated]).length]).toEqual([1, 1]);
  // Some hosts name the link in both ids and send the version beside them. Without it, no version matches.
  const named = { ...updated, modelId: "arch" };
  expect([{ versionId: "arch-v1" }, { versionId: "arch-v2" }, {}].map((v) => review(ours, [{ ...named, ...v }]).length)).toEqual([0, 1, 1]);
  // An index with no link id goes by the version it came from.
  const { linkId: _none, ...unnamed } = link(flights("a"));
  expect(review(ours, [unnamed])).toEqual([]);
  // An older import doesn't say which link it came from, and this may be another copy of the file.
  expect(review(cameIn(parts), [link(flights("a"))])).toHaveLength(1);
  // Drawn here without an import, it says nothing about the linked one. With no link there is nothing to say.
  expect(lint(native, [link(flights("a"))])).toHaveLength(1);
  expect(lint(native, [])).toEqual([]);
});

it("keeps an acceptance for that version of the link only", () => {
  const first = link(flights("a"));
  const accepted = new Set(lint(two, [first]).map((f) => f.id));
  expect(lint(two, [first], { accepted })).toEqual([]);
  // The same ids in the next version can be a different stair. Some hosts name the link in both ids.
  expect(lint(two, [{ ...first, modelId: "arch-v2" }], { accepted })).toHaveLength(1);
  const named = (versionId: string) => ({ ...first, modelId: "arch", versionId });
  expect(lint(two, [named("arch-v1")], { accepted: new Set(lint(two, [named("arch-v1")]).map((f) => f.id)) })).toEqual([]);
  expect(lint(two, [named("arch-v2")], { accepted: new Set(lint(two, [named("arch-v1")]).map((f) => f.id)) })).toHaveLength(1);
});

it("follows the stair checks' switches, the linked-model setting and what was asked for", () => {
  const linked = [link(flights("a"))];
  const off = (ids: string[]) => ({ rule_overrides: Object.fromEntries(ids.map((id) => [id, { enabled: false }])) });
  const stairRules = BUILDING_CODE_CHECKS.filter((c) => c.kinds.includes("architecture.stair")).map((c) => c.id);
  expect(lint(two, linked, off(stairRules.slice(1)))).toHaveLength(1);
  expect(lint(two, linked, off(stairRules))).toEqual([]);
  expect(lint(two, linked, { include_linked: false })).toEqual([]);
  expect(lint(two, linked, { rule_overrides: { [BUILDING_CODE_UNVERIFIED_RULE]: { severity: "warning" } } })).toEqual([expect.objectContaining({ severity: "warning" })]);
  expect(review(two, linked, { rules: [STAIR_LANDING_RULE, STAIR_WIDTH_RULE] })).toHaveLength(1);
  expect(review(two, linked, { rules: [GARAGE_CLEAR_HEIGHT_RULE] })).toEqual([]);
  expect(review(two, linked, { ids: ["st"] })).toEqual([]);
  // Asked for one, it counts, names and lists that one.
  expect(review(two, [link([...flights("a"), ...flights("b", 4570)])], { ids: ["b-2"] })).toEqual([expect.objectContaining({
    message: `1 linked stair flight in Arch.ifc not checked ("Stair:Concrete Pan:2"). Code checks can't measure linked stairs. Check it by hand.`,
    linked: [expect.objectContaining({ globalId: "b-2" })], at: expect.objectContaining({ level: "L2" }),
  })]);
});
