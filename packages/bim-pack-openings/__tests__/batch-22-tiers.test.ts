/** @jest-environment node */
// Batch 22 (S1, proposed): a tier and a citation slot for every rule (src/tiers.ts), a "not checked" rule that carries
// the worst tier of the checks it can't decide, and a comparator that puts an undecided life-safety finding above
// every decided warning. The last block keeps the pre-tier gate findings and verdict from cb9d7e5d, with the
// registered rule versions now disclosed by the lint engine. All values are made up.
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import { LINT_RULE_POINT, type Finding, type RuleDef } from "@permitzip/bim-pack/runtime";
import { ALL_LAYOUT_RULE_IDS, ALL_LIBRARY_RULE_IDS, ALL_RULE_IDS, PACK_ID, RETIRED_RULE_IDS, RULE_BASIS, TIERS, compareFindings, isNotChecked, sortFindings, tierOf, type AnyOpeningsRuleId, type Tier } from "../src";
import { buildGateModel } from "./fixtures/made-up-openings";
import { openingsSet } from "./helpers/model";

const set = openingsSet();
const base = buildGateModel(set);
const ID_RULES: readonly string[] = [...ALL_RULE_IDS, ...ALL_LIBRARY_RULE_IDS, ...ALL_LAYOUT_RULE_IDS];
const packRules = (): RuleDef[] => withPackSet(set, () => set.items(LINT_RULE_POINT)).filter((r) => r.pack === PACK_ID);
const basis = (id: string) => RULE_BASIS[id as AnyOpeningsRuleId];
/** TIERS runs worst first. */
const worst = (ts: readonly Tier[]): Tier => TIERS[Math.min(...ts.map((t) => TIERS.indexOf(t)))]!;
const finding = (rule: string, severity: Finding["severity"]): Finding => ({ id: `${rule}:D-1`, rule, severity, elementIds: ["D-1"], at: { level: "L1", x_ft: 0, y_ft: 0, z_ft: 0 }, message: "made up" });
const undecidedLifeSafety = (f: { readonly rule: string }) => isNotChecked(f.rule) && tierOf(f.rule) === "life_safety";
const decidedWarning = (f: Finding) => f.severity === "warning" && !isNotChecked(f.rule);

// Batch 23 (S1 review, mutant M9): every "not checked" rule and the rules it stands for, frozen here as data. The
// inheritance test only holds a row to its own list, so trimming a list could lower a tier unseen; now a list edit in
// src/tiers.ts must also edit this table. An empty list is a declared tier. Batch 25: a list names rules that go silent
// where its rule fires, never one that still runs; the four record-missing lists share one rule (src/tiers.ts).
const STANDS_FOR: Readonly<Record<string, readonly string[]>> = {
  "openings.rating_not_checked": ["door_rating_mismatch", "rated_door_closer", "rated_door_latching", "rated_door_leaf_closing", "rated_door_hold_open"],
  "openings.door_rating_unreadable": ["door_rating_mismatch", "rated_door_closer", "rated_door_latching", "rated_door_leaf_closing", "rated_door_hold_open"],
  "openings.hardware_set_missing": [
    "rated_door_closer",
    "rated_door_latching",
    "rated_door_leaf_closing",
    "rated_door_hold_open",
    "pair_hardware_missing",
    "pair_hardware_on_single_leaf",
    "hardware_handing_mismatch",
    "egress_blocked",
    "egress_held_fail_safe",
    "egress_lock_operation",
    "egress_lock_key",
    "egress_single_motion",
  ],
  "openings.exit_not_checked": ["exit_clear_width", "exit_swing_direction", "egress_blocked", "egress_held_fail_safe", "egress_lock_operation", "egress_lock_key", "egress_single_motion"],
  "openings.door_operation_not_checked": ["rated_door_leaf_closing", "pair_hardware_missing", "pair_hardware_on_single_leaf"],
  "openings.lib_door_type_missing": ["lib_fire_door_not_rated", "lib_compatibility_review", "lib_not_assignable", "lib_product_open", "lib_conditional_review"],
  "openings.lib_frame_type_missing": ["lib_compatibility_review", "lib_not_assignable", "lib_product_open", "lib_conditional_review"],
  "openings.lib_security_type_missing": [
    "lib_security_devices_none",
    "lib_set_not_default",
    "lib_electrified_contradiction",
    "lib_electrified_review",
    "lib_transfer_ep10c",
    "lib_scramble_stop",
    "lib_not_assignable",
    "lib_model_conflict",
    "lib_product_open",
    "lib_conditional_review",
  ],
  "openings.lib_requirement_unknown": [
    "lib_electrified_contradiction",
    "lib_electrified_no_actuator",
    "lib_security_devices_none",
    "lib_electrified_review",
    "lib_fire_door_not_rated",
    "lib_fire_assembly_review",
    "lib_fire_closer_unknown",
    "lib_fire_smoke_review",
    "lib_egress_review",
    "lib_accessible_review",
    "lib_weathering_set_missing",
    "lib_weathering_review",
    "lib_fire_rating_missing",
  ],
  "openings.lib_weathering_state_unrecorded": ["lib_not_assignable"],
  "openings.lib_electrified_no_actuator": [],
  "openings.lib_fire_closer_unknown": [],
  "openings.lib_weathering_set_missing": ["lib_weathering_state_unrecorded", "lib_not_assignable", "lib_product_open", "lib_conditional_review"],
  "openings.lib_fire_rating_missing": [],
};

// Batch 24 (S1 fixes, mutant M6): every rule's tier, frozen here as data. The inheritance test holds a tier only when
// it is the sole worst entry of some list, so a decided rule could drop a tier unseen; now a tier correction in
// src/tiers.ts must also edit this table. Each id appears once.
const TIER_FROZEN: Readonly<Record<Tier, readonly string[]>> = {
  life_safety: [
    "rating_not_checked",
    "door_rating_mismatch",
    "door_rating_unreadable",
    "rated_door_closer",
    "rated_door_latching",
    "rated_door_leaf_closing",
    "rated_door_hold_open",
    "hardware_set_missing",
    "exit_swing_direction",
    "exit_clear_width",
    "exit_not_checked",
    "egress_blocked",
    "egress_lock_operation",
    "egress_lock_key",
    "egress_held_fail_safe",
    "egress_single_motion",
    "door_operation_not_checked",
    "lib_door_type_missing",
    "lib_requirement_unknown",
    "lib_fire_door_not_rated",
    "lib_fire_assembly_review",
    "lib_fire_closer_unknown",
    "lib_fire_smoke_review",
    "lib_egress_review",
    "lib_fire_rating_missing",
  ],
  code: ["lib_accessible_review"],
  coordination: [
    "door_swing_plan_overlap",
    "hardware_handing_mismatch",
    "pair_hardware_missing",
    "pair_hardware_on_single_leaf",
    "lib_set_unknown",
    "lib_door_type_unknown",
    "lib_frame_type_missing",
    "lib_frame_type_unknown",
    "lib_security_type_missing",
    "lib_security_type_unknown",
    "lib_weathering_set_unknown",
    "lib_set_unmapped",
    "lib_quantity_unknown",
    "lib_component_overlap",
    "lib_product_open",
    "lib_f15_conflict",
    "lib_model_conflict",
    "lib_model_not_orderable",
    "lib_legacy_closer",
    "lib_not_assignable",
    "lib_weathering_state_unrecorded",
    "lib_transfer_ep10c",
    "lib_scramble_stop",
    "lib_electrified_contradiction",
    "lib_electrified_no_actuator",
    "lib_security_devices_none",
    "lib_set_not_default",
    "lib_electrified_review",
    "lib_weathering_set_missing",
    "lib_weathering_review",
    "lib_conditional_review",
    "lib_compatibility_review",
  ],
  cosmetic: ["lib_finish_set_unknown"],
};

describe("every rule has a tier and a citation slot", () => {
  it("every rule id in src/ids.ts, and every rule the add-on contributes, has one entry; no other id does", () => {
    const ids = [...ID_RULES].sort();
    expect(Object.keys(RULE_BASIS).sort()).toStrictEqual(ids);
    expect(packRules().map((r) => r.id).sort()).toStrictEqual(ids);
    for (const id of RETIRED_RULE_IDS) expect([id, tierOf(id)]).toStrictEqual([id, undefined]);
  });

  it("each entry has a known tier and a citation of code, edition, clause (empty until confirmed) and a note", () => {
    for (const id of ID_RULES) {
      const b = basis(id);
      const c = b.citation;
      const slot = (v: unknown) => v === null || (typeof v === "string" && v.trim() !== "");
      expect([id, TIERS.includes(b.tier), Object.keys(c).sort(), slot(c.code) && slot(c.edition) && slot(c.clause), typeof c.note === "string" && c.note.trim() !== ""]).toStrictEqual([
        id,
        true,
        ["clause", "code", "edition", "note"],
        true,
        true,
      ]);
    }
  });

  it("a rule that reports a check it couldn't decide is marked, and carries the worst tier of the checks it stands for", () => {
    for (const r of packRules()) {
      const b = basis(r.id);
      // Every info rule is a "not checked" (README, the opening library's unknown level).
      if (r.severity === "info") expect([r.id, isNotChecked(r.id)]).toStrictEqual([r.id, true]);
      const stands = b.notChecked?.standsFor ?? [];
      for (const s of stands) expect([r.id, s, s !== r.id && ID_RULES.includes(s)]).toStrictEqual([r.id, s, true]);
      // An empty list is a declared tier: the check it stands for has no rule of its own.
      if (stands.length) expect([r.id, b.tier]).toStrictEqual([r.id, worst(stands.map((s) => basis(s).tier))]);
      expect([r.id, tierOf(r.id)]).toStrictEqual([r.id, b.tier]);
    }
  });

  it("each not-checked rule stands for exactly the rules frozen in this test, so a list edit is a visible test edit", () => {
    const sorted = (xs: readonly string[]) => [...xs].sort();
    const actual = Object.fromEntries(
      ID_RULES.flatMap((id): [string, string[]][] => {
        const nc = basis(id).notChecked;
        return nc ? [[id, sorted(nc.standsFor)]] : [];
      }),
    );
    const frozen = Object.fromEntries(Object.entries(STANDS_FOR).map(([id, s]): [string, string[]] => [id, sorted(s.map((x) => `openings.${x}`))]));
    expect(actual).toStrictEqual(frozen);
  });

  it("each rule has exactly the tier frozen in this test, so a tier correction is a visible test edit", () => {
    const pairs = Object.entries(TIER_FROZEN).flatMap(([t, ids]) => ids.map((id): [string, string] => [`openings.${id}`, t]));
    // Batch 25: a duplicate fails by name first; the count alone would only say 59 against 58.
    const listed = pairs.map(([id]) => id);
    expect(listed.filter((id, i) => listed.indexOf(id) !== i)).toStrictEqual([]);
    expect(pairs.length).toBe(ID_RULES.length);
    expect(Object.fromEntries(ID_RULES.map((id) => [id, tierOf(id)]))).toStrictEqual(Object.fromEntries(pairs));
  });
});

describe("an undecided life-safety rule sorts above every warning", () => {
  it("every pair from the rule metadata, also when a project overrides the undecided rule to a warning", () => {
    const rules = packRules();
    const undecided = rules.filter((r) => undecidedLifeSafety({ rule: r.id }));
    const warnings = [...rules.filter((r) => r.severity === "warning" && !isNotChecked(r.id)).map((r) => r.id), "other_addon.made_up_warning"];
    expect([undecided.length > 0, warnings.length > 1]).toStrictEqual([true, true]);
    const wrong: string[] = [];
    for (const u of undecided) {
      for (const sev of [u.severity, "warning"] as const) {
        for (const w of warnings) {
          const fu = finding(u.id, sev);
          const fw = finding(w, "warning");
          if (!(compareFindings(fu, fw) < 0 && compareFindings(fw, fu) > 0)) wrong.push(`${u.id} (${sev}) vs ${w}`);
        }
      }
    }
    expect(wrong).toStrictEqual([]);
  });

  it("on the gate fixture: the engine's order puts a not-checked below the warnings; sortFindings puts every one above", () => {
    const found = runPackLint(base, set).filter((f) => f.rule.startsWith("openings."));
    const last = (fs: readonly Finding[]) => Math.max(...fs.flatMap((f, i) => (undecidedLifeSafety(f) ? [i] : [])));
    const first = (fs: readonly Finding[]) => Math.min(...fs.flatMap((f, i) => (decidedWarning(f) ? [i] : [])));
    expect(found.filter(undecidedLifeSafety).map((f) => f.rule).sort()).toStrictEqual(["openings.door_operation_not_checked", "openings.door_rating_unreadable", "openings.exit_not_checked", "openings.hardware_set_missing", "openings.rating_not_checked"]);
    expect(found.filter(decidedWarning).length).toBeGreaterThan(0);
    // The hole S1 closes in the add-on: bim-lint sorts severity first, so an info "not checked" lands after the warnings.
    expect(last(found)).toBeGreaterThan(first(found));
    const sorted = sortFindings(found);
    expect(last(sorted)).toBeLessThan(first(sorted));
    const byId = (a: Finding, b: Finding) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    expect([...sorted].sort(byId)).toStrictEqual([...found].sort(byId));
  });
});

describe("tiers change no finding, severity or verdict on the gate fixture", () => {
  // Elements, rules, severities and finding ids were captured before tiers at cb9d7e5d.
  // Pin versions independently too. The engine used to omit them, so every line once read v1.
  const EXPECTED_FINDINGS: readonly string[] = [
    "D-F1+W-F1+etype:openings_rt:TEST-ONLY-RATING-TABLE openings.door_rating_mismatch error v3 openings.door_rating_mismatch:D-F1|W-F1|etype:openings_rt:TEST-ONLY-RATING-TABLE",
    "D-F10+etype:openings_et:TEST-ONLY-EXIT-TABLE openings.exit_clear_width error v3 openings.exit_clear_width:D-F10|etype:openings_et:TEST-ONLY-EXIT-TABLE",
    "D-F11 openings.exit_not_checked info v3 openings.exit_not_checked:D-F11",
    "D-F12+etype:openings_hw:HW-F12 openings.egress_blocked error v3 openings.egress_blocked:D-F12|etype:openings_hw:HW-F12",
    "D-F13+etype:openings_hw:HW-F13 openings.egress_lock_key error v1 openings.egress_lock_key:D-F13|etype:openings_hw:HW-F13",
    "D-F14+etype:openings_hw:HW-F14 openings.egress_held_fail_safe warning v2 openings.egress_held_fail_safe:D-F14|etype:openings_hw:HW-F14",
    "D-F15+etype:openings_hw:HW-F15 openings.egress_single_motion error v1 openings.egress_single_motion:D-F15|etype:openings_hw:HW-F15",
    "D-F16+etype:openings_hw:HW-F16 openings.rated_door_latching error v1 openings.rated_door_latching:D-F16|etype:openings_hw:HW-F16",
    "D-F17+etype:openings_hw:HW-F17 openings.rated_door_leaf_closing error v2 openings.rated_door_leaf_closing:D-F17|etype:openings_hw:HW-F17",
    "D-F18+etype:openings_hw:HW-F18 openings.egress_lock_operation error v2 openings.egress_lock_operation:D-F18|etype:openings_hw:HW-F18",
    "D-F19 openings.door_operation_not_checked info v2 openings.door_operation_not_checked:D-F19",
    "D-F2+etype:openings_hw:HW-F2 openings.rated_door_closer error v1 openings.rated_door_closer:D-F2|etype:openings_hw:HW-F2",
    "D-F20+etype:openings_hw:HW-F20 openings.pair_hardware_on_single_leaf warning v1 openings.pair_hardware_on_single_leaf:D-F20|etype:openings_hw:HW-F20",
    "D-F3+etype:openings_hw:HW-F3 openings.rated_door_hold_open error v2 openings.rated_door_hold_open:D-F3|etype:openings_hw:HW-F3",
    "D-F4 openings.hardware_set_missing warning v1 openings.hardware_set_missing:D-F4",
    "D-F5+etype:openings_hw:HW-F5 openings.hardware_handing_mismatch warning v3 openings.hardware_handing_mismatch:D-F5|etype:openings_hw:HW-F5",
    "D-F6+etype:openings_hw:HW-F6 openings.pair_hardware_missing warning v1 openings.pair_hardware_missing:D-F6|etype:openings_hw:HW-F6",
    "D-F7 openings.door_rating_unreadable warning v1 openings.door_rating_unreadable:D-F7",
    "D-F8+W-F8 openings.rating_not_checked info v3 openings.rating_not_checked:D-F8|W-F8",
    "D-F9+etype:openings_et:TEST-ONLY-EXIT-TABLE openings.exit_swing_direction error v3 openings.exit_swing_direction:D-F9|etype:openings_et:TEST-ONLY-EXIT-TABLE",
  ];
  const BEFORE_VERDICT = { error: 11, warning: 6, info: 3, passes: false };

  it("preserves pre-tier finding ids, severities and verdict while disclosing registered rule versions", () => {
    const found = runPackLint(base, set).filter((f) => f.rule.startsWith("openings."));
    const versions = new Map(packRules().map((rule) => [rule.id, String(rule.version)]));
    for (const f of found) expect([f.rule, f.ruleVersion ?? "1"]).toStrictEqual([f.rule, versions.get(f.rule)]);
    const lines = found.map((f) => `${f.elementIds.join("+")} ${f.rule} ${f.severity} v${f.ruleVersion ?? "1"} ${f.id}`).sort();
    const count = (s: Finding["severity"]) => found.filter((f) => f.severity === s).length;
    // Counted from the findings, not the engine: its only verdict, open_errors (bim-lint block.ts), is scoped to one
    // edit and counts every add-on's errors. It counts errors only, so here too an error fails.
    const verdict = { error: count("error"), warning: count("warning"), info: count("info"), passes: count("error") === 0 };
    expect(lines).toStrictEqual(EXPECTED_FINDINGS);
    expect(verdict).toStrictEqual(BEFORE_VERDICT);
  });
});
