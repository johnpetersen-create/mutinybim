/**
 * @jest-environment node
 *
 * A grouped finding lists its first eight elements. Its id covers all of them, so an accepted warning never hides a
 * vent that joined the group later.
 */
import { DEFAULT_LINT_CONFIG, findingIdElementIds, LintEngine, type Finding } from "@permitzip/bim-lint";
import { plumbingRules } from "../src";
import { FT, VentBuilding } from "./issue-1128-fixtures";
import { lavWithVent, trunk } from "./vent-roof-scene";

/** Lavatories whose vents end with no roof modeled over them, along one drain in the order given. */
function vents(ids: readonly string[]): LintEngine {
  const b = new VentBuilding();
  trunk(b);
  ids.forEach((id, i) => { lavWithVent(b, id, (1.5 + i * 2.8) * FT, "vtr"); });
  const engine = new LintEngine(plumbingRules);
  engine.build(b.head);
  return engine;
}
const review = (engine: LintEngine, accepted: readonly Finding[] = []): Finding[] =>
  engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, accepted: new Set(accepted.map((f) => f.id)) }).filter((f) => f.rule === "vent-roof-review");
const names = (n: number) => Array.from({ length: n }, (_, i) => `v${i}`);
const out = (id: string) => `${id}-out`;

it("an accepted group of eight comes back when a ninth vent joins it, and so does nine at the tenth", () => {
  for (const n of [8, 9]) {
    const accepted = review(vents(names(n)));
    expect(accepted).toHaveLength(1);
    expect(review(vents(names(n)), accepted)).toEqual([]);
    const [back] = review(vents(names(n + 1)), accepted);
    // Still short: the first eight, and words that say there are more.
    expect(back?.elementIds).toEqual(names(8).map(out));
    expect(back?.message).toMatch(/V7-OUT and others, so whether they clear the roof is not check/);
  }
});

it("one vent swapped for another past the first eight brings the warning back, at the same count", () => {
  const accepted = review(vents([...names(8), "v8", "v9"]));
  expect(review(vents([...names(8), "v8", "w9"]), accepted)).toHaveLength(1);
});

it("the same vents in another order keep the id", () => {
  const ids = names(10);
  const [a] = review(vents(ids)), [b] = review(vents([...ids].reverse()));
  expect(a?.id).toBeDefined();
  expect(b?.id).toBe(a?.id);
});

it("a group of eight or fewer keeps the id it always had, so what was accepted stays accepted", () => {
  for (const n of [1, 7, 8]) {
    expect(review(vents(names(n))).map((f) => f.id)).toEqual([`vent-roof-review:${names(n).map(out).join("|")}|subject:vent_terminal_roof_unverified`]);
  }
});

it("a group past eight is found again from the elements its id names, without a check of the whole model", () => {
  const engine = vents(names(10));
  const [group] = review(engine);
  if (!group) throw new Error("no finding");
  const ids = findingIdElementIds(group.id);
  expect(names(10).map(out)).toEqual(expect.arrayContaining(ids));
  expect(engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, ids }).map((f) => f.id)).toContain(group.id);
});
