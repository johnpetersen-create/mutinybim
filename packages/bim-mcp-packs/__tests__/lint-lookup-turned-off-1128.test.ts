/**
 * @jest-environment node
 *
 * Re-accepting a finding of a rule the project turned off (#1128 review): the
 * lookup that confirms the finding exists checks with that rule on, so a
 * stored "off" can't make an existing acceptance look like a missing finding.
 */
import { DEFAULT_SETTINGS, planCommit, type Command, type ModelState } from "@permitzip/bim-kernel";
import { ALL_RULES, DEFAULT_LINT_CONFIG, LintEngine, type RuleDef } from "@permitzip/bim-lint";
import { lookupCurrentFinding } from "../src/coordination/lint";

const FT = 304.8;
const RULE = "custom.level-height";
const heightRule: RuleDef = {
  id: RULE,
  version: 1,
  pack: "custom_addon",
  severity: "warning",
  title: "Level above 20 ft",
  scope: "element",
  kinds: ["level"],
  run: (ctx, el) => {
    if (el.kind !== "level" || el.elevationMm <= 20 * FT) return;
    ctx.emit({ rule: RULE, severity: "warning", elementIds: [el.id], at: { level: el.name, x_ft: 0, y_ft: 0, z_ft: 0 }, message: `${el.name} is above 20 ft` });
  },
};

function commit(model: ModelState, command: Command, n: number): ModelState {
  const d = planCommit(model, [], { idempotencyKey: `lookup-1128-${n}-key`, baseRevision: model.revision, actor: { id: "user:reviewer", name: "Reviewer", kind: "human" }, command });
  if (!d.ok) throw new Error(d.error.message);
  return d.model;
}

describe("lookupCurrentFinding with stored settings (#1128)", () => {
  let model: ModelState = { modelId: "sample-warehouse", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  model = commit(model, { type: "create_level", levelId: "lvl-roof", name: "ROOF", elevationMm: 24.5 * FT }, 1);
  const findingId = `${RULE}:lvl-roof`;
  const engine = () => {
    const e = new LintEngine([...ALL_RULES, heightRule]);
    e.build(model, []);
    return e;
  };

  it("finds the finding before the rule is turned off (control)", () => {
    expect(lookupCurrentFinding(engine(), model, DEFAULT_LINT_CONFIG, findingId)).toMatchObject({ status: "found", finding: { id: findingId } });
  });

  it("still finds it after the project turned the rule off", () => {
    model = commit(model, { type: "save_catalog_entry", entry: { type: "lint_settings", name: "Project", rules: { [RULE]: { enabled: false, note: "Roof level approved" } } } } as Command, 2);
    // The ordinary check no longer reports it.
    expect(engine().check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }).some((f) => f.id === findingId)).toBe(false);
    expect(lookupCurrentFinding(engine(), model, DEFAULT_LINT_CONFIG, findingId)).toMatchObject({ status: "found", finding: { id: findingId } });
    // A finding that really isn't there is still missing.
    expect(lookupCurrentFinding(engine(), model, DEFAULT_LINT_CONFIG, `${RULE}:lvl-none`)).toEqual({ status: "missing" });
  });
});
