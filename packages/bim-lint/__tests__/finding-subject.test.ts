/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { catalogEntryOf, type Command } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, clashComparisonKey, findingId, lintEdit, type RuleDef } from "../src";
import { Model } from "./fixtures";

const TABLE = "Reviewed template";
const LEVEL = "lvl-1";
const options = { config: DEFAULT_LINT_CONFIG };
const at = { level: "Level 1", x_ft: 0, y_ft: 0, z_ft: 0 };

const reviewsTable: RuleDef = {
  id: "fixture-review",
  version: 1,
  pack: "coordination",
  severity: "warning",
  title: "Review against a saved template",
  scope: "element",
  kinds: ["level"],
  reads: ["service_catalog"],
  run(ctx, el) {
    if (el.id !== LEVEL) return;
    const table = catalogEntryOf(ctx.model.elements, "circuit_template", TABLE);
    if (!table) return;
    ctx.emit({ rule: "fixture-review", severity: "warning", elementIds: [el.id], subject: table.description ?? "", at, message: `Reviewed against ${table.description}` });
  },
};

const save = (description: string): Command => ({
  type: "save_catalog_entry",
  entry: { type: "circuit_template", name: TABLE, description, rules: [{ room: "bedroom", devices: "receptacles" }] },
});

function check(model: Model, rules: readonly RuleDef[], accepted: readonly string[] = []) {
  const engine = new LintEngine(rules);
  engine.build(model.head);
  return engine.check({ ...options, accepted: new Set(accepted) });
}

describe("lint finding subject invalidation (#512 / #446)", () => {
  it("carries the active rule version to the ledger without renaming the finding", () => {
    const model = new Model();
    model.ok(save("edition A"));
    const [original] = check(model, [reviewsTable]);
    const [changed] = check(model, [{ ...reviewsTable, version: 2 }]);
    expect(original).toBeDefined();
    expect(original?.ruleVersion).toBeUndefined();
    expect(changed?.id).toBe(original?.id);
    expect(changed?.ruleVersion).toBe("2");
  });

  it("keeps a rule's explicit finding version", () => {
    const rule: RuleDef = {
      ...reviewsTable, version: 2,
      run(ctx, el) {
        ctx.emit({ rule: reviewsTable.id, ruleVersion: "2a", severity: "warning", elementIds: [el.id], at, message: "Review" });
      },
    };
    expect(check(new Model(), [rule])[0]?.ruleVersion).toBe("2a");
  });

  it("invalidates prior acceptance when the reviewed subject changes", () => {
    const model = new Model();
    model.ok(save("edition A"));
    const [first] = check(model, [reviewsTable]);
    expect(first?.id).toBe(`fixture-review:${LEVEL}|subject:edition A`);
    const accepted = [first?.id ?? ""];
    expect(check(model, [reviewsTable], accepted)).toEqual([]);

    model.ok(save("edition B"));
    const after = check(model, [reviewsTable], accepted);
    expect(after.map((f) => f.id)).toEqual([`fixture-review:${LEVEL}|subject:edition B`]);
  });

  it("announces the new finding when an edit changes the reviewed subject", () => {
    const model = new Model();
    model.ok(save("edition A"));
    const before = model.head;
    const engine = new LintEngine([reviewsTable]);
    engine.build(before);
    const changedIds = model.ok(save("edition B"));
    const result = lintEdit(engine, { before, after: model.head, changedIds, options, budgetMs: Infinity });
    expect(result.status).toBe("ok");
    expect(result.resolved).toEqual([`fixture-review:${LEVEL}|subject:edition A`]);
    expect(result.new.map((f) => f.msg)).toEqual(["Reviewed against edition B"]);
  });

  it("escapes separator characters and preserves plain finding IDs when subject is omitted", () => {
    expect(findingId("r", ["b", "a"])).toBe("r:a|b");
    expect(findingId("r", ["b", "a"], [], "pricing_baseline:abc")).toBe("r:a|b|subject:pricing_baseline:abc");
    expect(findingId("r", ["a"], [], "x|b")).toBe("r:a|subject:x%7Cb");
  });
});

it("compares linked findings by the model and GlobalId together, independent of link order", () => {
  const link = (modelId: string, globalId: string) => ({ modelId, globalId, name: "Wall", ifcClass: "IfcWall" });
  const linked = [link("west", "1"), link("east", "2")];
  const id = findingId("clash-hard", ["duct"], linked);
  const key = clashComparisonKey({ id, linked });
  expect(clashComparisonKey({ id })).toBe(id);
  expect(clashComparisonKey({ id, linked: [...linked].reverse(), ruleVersion: "1" })).toBe(key);
  expect(clashComparisonKey({ id, linked, ruleVersion: "2" })).not.toBe(key);
  const swapped = [link("east", "1"), link("west", "2")];
  expect(findingId("clash-hard", ["duct"], swapped)).toBe(id);
  expect(clashComparisonKey({ id, linked: swapped })).not.toBe(key);
});
