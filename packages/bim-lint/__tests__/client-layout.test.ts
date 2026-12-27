// SPDX-License-Identifier: Apache-2.0
import { withUpgradePolicy, builtinPartType, reviewedLayout, reviewLayouts } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "../src";
import { DIFFUSER, Model } from "./fixtures";

const duplex = builtinPartType("builtin:duplex-receptacle@1")!;
const spec = {
  spaceId: "studio",
  source: "Client markup A",
  decidedBy: "Designer",
  label: "Studio outlets",
  typeIds: [duplex.id],
  count: 2,
  targets: [
    { use: "Board", x: 500, y: 500, toleranceMm: 100 },
    { use: "Desk", x: 1000, y: 500, toleranceMm: 100 },
  ],
};
function studio() {
  const m = new Model();
  m.ok({
    type: "create_space",
    spaces: [
      {
        spaceId: "studio",
        levelId: "lvl-1",
        number: "A1",
        name: "Studio",
        outline: [
          { x: 0, y: 0 },
          { x: 8000, y: 0 },
          { x: 8000, y: 6000 },
          { x: 0, y: 6000 },
        ],
      },
    ],
  });
  return m;
}
function outlet(m: Model, n: number) {
  return m.ok({
    type: "place_part",
    partId: "p" + n,
    typeId: duplex.id,
    levelId: "lvl-1",
    ...(n === 1 ? { partType: duplex.definition } : {}),
    position: { x: n * 500, y: 500 },
    mark: "wrong-room",
    offsetMm: 400,
  });
}
function review(m: Model, input: unknown = spec) {
  m.ok({ type: "record_determination", determinationId: "review", confidence: "medium", ...reviewedLayout(input) });
}
function lint(m: Model) {
  const engine = new LintEngine();
  engine.build(m.head);
  return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["client-layout-drift"] });
}

it("warns on direct additions, with no rule for an unreviewed project", () =>
  withUpgradePolicy(
    () => true,
    () => {
      const m = studio();
      outlet(m, 1);
      expect(lint(m)).toEqual([]);
      review(m);
      expect(lint(m)[0]?.message).toContain("Desk");
      outlet(m, 2);
      expect(lint(m)).toEqual([]);
      for (let i = 3; i <= 9; i++) outlet(m, i);
      expect(lint(m)).toMatchObject([{ severity: "warning", message: expect.stringContaining("2 reviewed, 9 modeled (+7)") }]);
      const scoped = new LintEngine();
      scoped.build(m.head);
      expect(scoped.check({ config: DEFAULT_LINT_CONFIG, ids: ["p9"], onlyRules: ["client-layout-drift"] })).toHaveLength(1);
      expect(reviewLayouts(m.head).get("review")?.source).toBe(spec.source);
    },
  ));

it("detects a lost use at the same count and respects replacement history", () =>
  withUpgradePolicy(
    () => true,
    () => {
      const m = studio();
      outlet(m, 1);
      outlet(m, 3);
      review(m);
      expect(reviewLayouts(m.head).get("review")).toMatchObject({ actual: 2, missingUses: ["Desk"] });
      const next = reviewedLayout({ ...spec, source: "Markup B", targets: [] });
      m.ok({
        type: "supersede_determination",
        determinationId: "review",
        newDeterminationId: "next",
        value: next.value,
        inputs: next.inputs,
        title: next.title,
        reasoning: next.reasoning,
        decidedBy: next.decidedBy,
        confidence: "medium",
      });
      expect([...reviewLayouts(m.head).keys()]).toEqual(["next"]);
      expect(lint(m)).toEqual([]);
    },
  ));

it("matches overlapping uses one-to-one for another discipline", () =>
  withUpgradePolicy(
    () => true,
    () => {
      const m = studio();
      m.placeDiffuser("a", { x: 500, y: 500 });
      review(m, {
        ...spec,
        typeIds: [DIFFUSER!.id],
        label: "Supply air",
        targets: [
          { use: "General", x: 1000, y: 500, toleranceMm: 600 },
          { use: "Window", x: 500, y: 500, toleranceMm: 150 },
        ],
      });
      expect(lint(m)).toHaveLength(1);
      m.placeDiffuser("b", { x: 1500, y: 500 });
      expect(lint(m)).toEqual([]);
      m.ok({ type: "delete_elements", ids: ["a"], policy: "disconnect" });
      expect(lint(m)[0]?.message).toContain("Window");
    },
  ));

it("refuses malformed authoring and reports unavailable scope without inventing a zero", () =>
  withUpgradePolicy(
    () => true,
    () => {
      expect(() => reviewedLayout({ ...spec, count: -1 })).toThrow();
      const m = studio();
      review(m);
      expect(reviewLayouts(m.head).get("review")).toMatchObject({ state: "unverified" });
    },
  ));

it("stores a detailed room review within the graph command limits", () =>
  withUpgradePolicy(
    () => true,
    () => {
      const m = studio();
      const targets = Array.from({ length: 14 }, (_, i) => ({ use: "Desk " + i, x: i * 400, y: 500, toleranceMm: 150 }));
      outlet(m, 1);
      review(m, { ...spec, count: 14, targets });
      expect(reviewLayouts(m.head).get("review")?.missingUses).toHaveLength(13);
      expect(() => reviewedLayout({ ...spec, count: 60, targets: Array(50).fill(targets[0]) })).toThrow("Split");
    },
  ));
