import { withLintRank, type RuleDef } from "@permitzip/bim-lint";
import { waterStraightDrop } from "./water-straight-drop";
import { backflowRules } from "./backflow";
import { drainageRules } from "./drainage";
import { batch5cPlumbingRules, plumbingCodeRules, ventLayoutRules } from "./plumbing";

export {
  BACKFLOW_LABELS,
  BACKFLOW_LEVELS,
  BACKFLOW_RANK,
  backflowDeviceKindOf,
  backflowRules,
  backflowSatisfies,
  parseBackflowKind,
  requiredBackflowOf,
  type BackflowKind,
  type BackflowRequirement,
} from "./backflow";
export { drainageRules } from "./drainage";
export { batch5cPlumbingRules, plumbingCodeRules, plumbingRules, ventLayoutRules } from "./plumbing";
export {
  VENT_LAYOUT_RULES,
  analyzeVentLayout,
  checkVentLayout,
  type FixtureClass,
  type FixtureVenting,
  type VentLayoutAnalysis,
  type VentLayoutCode,
  type VentLayoutFinding,
  type VentLayoutRule,
} from "../checks/vent-layout";
export { checkAllPlumbingVenting } from "../checks/trap-venting";
export {
  PUMPED_DISCHARGE_PARAM,
  PUMPED_DISCHARGE_PARAMETERS,
  checkCircuitVenting,
  checkIslandVenting,
  checkStackVenting,
  isPumpedDischargePart,
  type VentingCheckKind,
  type VentingFinding,
  type VentingFindingCode,
} from "../checks/venting";

/** Drainage rules added after batch 5c (round 12): they run in the post-5c group, after the built-in connector checks (rank 1250), so no batch 5c rule moves. */
const AFTER_5C: ReadonlySet<string> = new Set(["drain-over-drainage-units", "large-drain-flat-slope", "sewer-walk"]);

/** Plumbing's lint rules at the places they ran when they were built in: the building sewer checks after the shared load rules, then the fixture and stack checks, then the WS-2 backflow and code checks (rank 910); rules added since run after the batch 5c ones. */
/** Where each rule's limits are set: the project's plumbing code rules, read and changed with plumbing.getCodeRules and plumbing.configureCodeRules. */
const CODE_RULE_LIMITS: Readonly<Record<string, string>> = {
  "wet-vent-sizing": "venting",
  "circuit-vent-check": "venting",
  "island-vent-check": "venting",
  "stack-vent-check": "venting",
  "unvented-fixture-trap": "venting",
  "cleanout-required-missing": "cleanouts",
  "vtr-air-intake-clearance": "drainage",
  "water-pressure-prv-required": "water",
};

const limitsOf = (group: string) => `plumbing.getCodeRules(ctx).${group} (set with plumbing.configureCodeRules)`;

function withCodeRuleLimits(rules: readonly RuleDef[], group?: string): readonly RuleDef[] {
  return rules.map((rule) => {
    const g = group ?? CODE_RULE_LIMITS[rule.id];
    return g ? { ...rule, limits: limitsOf(g) } : rule;
  });
}

export const PLUMBING_LINT_RULES: readonly RuleDef[] = [
  ...withLintRank(drainageRules.filter((r) => !AFTER_5C.has(r.id)), 800),
  ...withLintRank(batch5cPlumbingRules, 900),
  ...withLintRank(withCodeRuleLimits([...plumbingCodeRules, ...backflowRules]), 910),
  // The venting layout rules (#1128) run after the code rules they sit beside; no earlier rule moves.
  ...withLintRank(withCodeRuleLimits(ventLayoutRules, "venting"), 915),
  ...withLintRank(drainageRules.filter((r) => AFTER_5C.has(r.id)), 1250),
  ...withLintRank([waterStraightDrop], 1255),
];
