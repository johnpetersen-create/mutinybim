/**
 * Batch 22 (S1): a tier and a citation slot for every rule, in one table, so a correction is a data edit here.
 *
 * PROPOSED. Every tier below is a proposal until the add-on's practitioner confirms it. The tier names what goes
 * wrong in the building if the finding is real and ignored:
 * - life_safety: fire or smoke gets through the opening, or people can't get out through it;
 * - code: a code requirement that isn't life safety in a fire (accessibility here);
 * - coordination: the schedule, specification, library or order disagree (a field or procurement problem);
 * - cosmetic: appearance only.
 *
 * A tier changes no severity, finding id, rule version, pass or fail: the engine still sorts and counts by severity.
 * A rule that reports a check it couldn't decide (a "not checked") keeps its severity and carries the worst tier of
 * the checks it stands for (`notChecked.standsFor`; a test holds the two together, and freezes each list and every
 * rule's tier). A list names rules that go silent where the "not checked" fires, as a run shows, never a rule that
 * still runs: a rule on the same requirement for another record shares the citation note, not the list. An empty
 * list is a declared tier: the check it stands for has no rule of its own.
 *
 * Known hole: when the model holds no hardware-set records, hardware_set_missing is unavailable (rules/hardware.ts), so
 * no life-safety "not checked" appears and the closing and egress-lock rules return without a finding.
 *
 * A citation's code, edition and clause stay null until the practitioner adds them; the note names only the kind of
 * clause, never code text.
 */
import type { Finding } from "@permitzip/bim-pack/runtime";
import type { LayoutRuleId, LibraryRuleId, OpeningsRuleId } from "./ids";

/** Worst first. */
export const TIERS = ["life_safety", "code", "coordination", "cosmetic"] as const;
export type Tier = (typeof TIERS)[number];
export type AnyOpeningsRuleId = OpeningsRuleId | LibraryRuleId | LayoutRuleId;

export interface Citation {
  readonly code: string | null;
  readonly edition: string | null;
  readonly clause: string | null;
  /** The kind of clause that would cite the rule, or where its basis lives instead. Never code text. */
  readonly note: string;
}

export interface RuleBasis {
  readonly tier: Tier;
  readonly citation: Citation;
  /** Present on a rule that reports a check it couldn't decide. */
  readonly notChecked?: { readonly standsFor: readonly AnyOpeningsRuleId[] };
}

/** A citation slot with code, edition and clause still empty. */
const slot = (note: string): Citation => ({ code: null, edition: null, clause: null, note });

const SELF_CLOSING = "Self-closing requirement for closures in fire separations";
const ONE_OPERATION = "One-operation release of exit-door hardware from the egress side";
const OWNER_SECURITY = "Owner security standard";
const PRODUCT_IDENTITY = "No code clause: specification product identity";
const SCHEDULE = "No code clause: hardware schedule";
const WEATHERING = "No code clause: project weathering and envelope specification";
const ELECTRIFIED = "Owner requirement against the electrified hardware schedule";

/** One row per rule. The compiler refuses a missing or unknown rule id. */
export const RULE_BASIS: { readonly [K in AnyOpeningsRuleId]: RuleBasis } = {
  // Door rules (ids.ts RULE_IDS).
  "openings.rating_not_checked": {
    tier: "life_safety",
    citation: slot("Same clause as openings.door_rating_mismatch"),
    // With no rating kind loaded the closing rules skip every door; with the host missing, or a wall rating that
    // doesn't read or reads as implausible, a door not rated itself.
    notChecked: { standsFor: ["openings.door_rating_mismatch", "openings.rated_door_closer", "openings.rated_door_latching", "openings.rated_door_leaf_closing", "openings.rated_door_hold_open"] },
  },
  "openings.door_rating_mismatch": { tier: "life_safety", citation: slot("Closure fire-protection rating by fire-separation rating (the closure rating table)") },
  "openings.door_rating_unreadable": {
    tier: "life_safety",
    citation: slot("Closure rating table; label or marking of rated doors"),
    notChecked: { standsFor: ["openings.door_rating_mismatch", "openings.rated_door_closer", "openings.rated_door_latching", "openings.rated_door_leaf_closing", "openings.rated_door_hold_open"] },
  },
  "openings.rated_door_closer": { tier: "life_safety", citation: slot(SELF_CLOSING) },
  "openings.rated_door_latching": { tier: "life_safety", citation: slot("Positive-latching requirement for closures in fire separations") },
  "openings.rated_door_leaf_closing": { tier: "life_safety", citation: slot("Self-closing applied to each leaf of a pair, with a coordinator") },
  "openings.rated_door_hold_open": { tier: "life_safety", citation: slot("Hold-open devices on fire doors: release on fire alarm or smoke detection") },
  "openings.hardware_set_missing": {
    tier: "life_safety",
    citation: slot("None of its own: the self-closing, latching and exit-hardware clauses it leaves unchecked"),
    notChecked: {
      standsFor: [
        "openings.rated_door_closer",
        "openings.rated_door_latching",
        "openings.rated_door_leaf_closing",
        "openings.rated_door_hold_open",
        "openings.pair_hardware_missing",
        "openings.pair_hardware_on_single_leaf",
        "openings.hardware_handing_mismatch",
        "openings.egress_blocked",
        "openings.egress_held_fail_safe",
        "openings.egress_lock_operation",
        "openings.egress_lock_key",
        "openings.egress_single_motion",
      ],
    },
  },
  "openings.hardware_handing_mismatch": { tier: "coordination", citation: slot("No code clause: project hardware specification (handing convention)") },
  "openings.pair_hardware_missing": { tier: "coordination", citation: slot("No code clause on unrated pairs; positive latching of the inactive leaf on rated pairs") },
  "openings.pair_hardware_on_single_leaf": { tier: "coordination", citation: slot("No code clause: project hardware specification") },
  "openings.exit_swing_direction": { tier: "life_safety", citation: slot("Exit-door swing in the direction of travel above an occupant-load threshold") },
  "openings.exit_clear_width": { tier: "life_safety", citation: slot("Minimum clear width of exit doors by occupant load (egress capacity)") },
  "openings.exit_not_checked": {
    tier: "life_safety",
    citation: slot("Same clauses as openings.exit_clear_width and openings.exit_swing_direction; for a door marked No, the exit-hardware clauses too"),
    // Marked No with an occupant load, the door isn't an exit door (exit.ts isExitDoor), so the five egress-lock rules
    // return too (rules/egress.ts). Every other branch leaves width or swing unchecked, nothing more.
    notChecked: {
      standsFor: [
        "openings.exit_clear_width",
        "openings.exit_swing_direction",
        "openings.egress_blocked",
        "openings.egress_held_fail_safe",
        "openings.egress_lock_operation",
        "openings.egress_lock_key",
        "openings.egress_single_motion",
      ],
    },
  },
  "openings.egress_blocked": { tier: "life_safety", citation: slot("Electrified locking on exit doors: free egress on power loss and fire alarm") },
  "openings.egress_lock_operation": { tier: "life_safety", citation: slot(ONE_OPERATION) },
  "openings.egress_lock_key": { tier: "life_safety", citation: slot("Exit doors openable from the egress side without a key, tool or special knowledge") },
  "openings.egress_held_fail_safe": { tier: "life_safety", citation: slot("Same clause as openings.egress_blocked (release conditions)") },
  "openings.egress_single_motion": { tier: "life_safety", citation: slot("One-operation release of all latching on exit doors") },
  "openings.door_operation_not_checked": {
    tier: "life_safety",
    citation: slot("Same clause as openings.rated_door_leaf_closing"),
    notChecked: { standsFor: ["openings.rated_door_leaf_closing", "openings.pair_hardware_missing", "openings.pair_hardware_on_single_leaf"] },
  },

  // Layout rules (ids.ts LAYOUT_RULE_IDS). A leaf that can't open narrows the way out through the door.
  "openings.door_swing_plan_overlap": { tier: "coordination", citation: slot("Clear width and maneuvering clearance at doors; plan overlap only, height not checked") },

  // Opening-library rules (ids.ts LIBRARY_RULE_IDS, one per gate).
  // The four "record missing" rules (no door type, frame type, security type or weathering set) share one rule: each
  // stands for every gate that stops firing when a library record of its kind is taken away (its code made blank),
  // with the records as the library holds them: gates on the record's fields, lib_not_assignable (its status) and
  // gates on its component lines. Not the field's lib_*_unknown hold: a code not in the library brings no record
  // either, so blank and unknown are two states of one field, each its own rule. A library data edit can change a list.
  "openings.lib_set_unknown": { tier: "coordination", citation: slot("No code clause: hardware schedule completeness") },
  "openings.lib_door_type_missing": {
    tier: "life_safety",
    citation: slot("Same clause as openings.lib_fire_door_not_rated"),
    notChecked: { standsFor: ["openings.lib_fire_door_not_rated", "openings.lib_compatibility_review", "openings.lib_not_assignable", "openings.lib_product_open", "openings.lib_conditional_review"] },
  },
  "openings.lib_door_type_unknown": { tier: "coordination", citation: slot("No code clause: project door-type library") },
  "openings.lib_frame_type_missing": {
    tier: "coordination",
    citation: slot("No code clause: frame schedule"),
    notChecked: { standsFor: ["openings.lib_compatibility_review", "openings.lib_not_assignable", "openings.lib_product_open", "openings.lib_conditional_review"] },
  },
  "openings.lib_frame_type_unknown": { tier: "coordination", citation: slot("No code clause: project frame-type library") },
  "openings.lib_security_type_missing": {
    tier: "coordination",
    citation: slot(OWNER_SECURITY),
    notChecked: {
      standsFor: [
        "openings.lib_security_devices_none",
        "openings.lib_set_not_default",
        "openings.lib_electrified_contradiction",
        "openings.lib_electrified_review",
        "openings.lib_transfer_ep10c",
        "openings.lib_scramble_stop",
        "openings.lib_not_assignable",
        "openings.lib_model_conflict",
        "openings.lib_product_open",
        "openings.lib_conditional_review",
      ],
    },
  },
  "openings.lib_security_type_unknown": { tier: "coordination", citation: slot(OWNER_SECURITY) },
  "openings.lib_weathering_set_unknown": { tier: "coordination", citation: slot(WEATHERING) },
  "openings.lib_finish_set_unknown": { tier: "cosmetic", citation: slot("No code clause: project finish schedule (finish designations)") },
  "openings.lib_requirement_unknown": {
    tier: "life_safety",
    citation: slot("Clauses that put an opening in a fire separation, on an exit path or on an accessible route"),
    notChecked: {
      standsFor: [
        "openings.lib_electrified_contradiction",
        "openings.lib_electrified_no_actuator",
        "openings.lib_security_devices_none",
        "openings.lib_electrified_review",
        "openings.lib_fire_door_not_rated",
        "openings.lib_fire_assembly_review",
        "openings.lib_fire_closer_unknown",
        "openings.lib_fire_smoke_review",
        "openings.lib_egress_review",
        "openings.lib_accessible_review",
        "openings.lib_weathering_set_missing",
        "openings.lib_weathering_review",
        "openings.lib_fire_rating_missing",
      ],
    },
  },
  "openings.lib_set_unmapped": { tier: "coordination", citation: slot("No code clause: hardware schedule completeness") },
  "openings.lib_quantity_unknown": { tier: "coordination", citation: slot("No code clause: hardware schedule quantities") },
  "openings.lib_component_overlap": { tier: "coordination", citation: slot(SCHEDULE) },
  "openings.lib_product_open": { tier: "coordination", citation: slot("No code clause: specification basis of design and substitutions") },
  "openings.lib_f15_conflict": { tier: "coordination", citation: slot("No code clause: lockset function designation in the hardware standard the specification cites") },
  "openings.lib_model_conflict": { tier: "coordination", citation: slot(`${PRODUCT_IDENTITY} (model register)`) },
  "openings.lib_model_not_orderable": { tier: "coordination", citation: slot(PRODUCT_IDENTITY) },
  "openings.lib_legacy_closer": { tier: "coordination", citation: slot("No code clause: specification product availability and substitutions") },
  "openings.lib_not_assignable": { tier: "coordination", citation: slot("No code clause: owner library status") },
  "openings.lib_weathering_state_unrecorded": { tier: "coordination", citation: slot("No code clause: owner library status"), notChecked: { standsFor: ["openings.lib_not_assignable"] } },
  "openings.lib_transfer_ep10c": { tier: "coordination", citation: slot(`${PRODUCT_IDENTITY} (power transfer)`) },
  "openings.lib_scramble_stop": { tier: "coordination", citation: slot("No code clause: owner STOP list") },
  "openings.lib_electrified_contradiction": { tier: "coordination", citation: slot(ELECTRIFIED) },
  "openings.lib_electrified_no_actuator": { tier: "coordination", citation: slot(ELECTRIFIED), notChecked: { standsFor: [] } },
  "openings.lib_security_devices_none": { tier: "coordination", citation: slot(OWNER_SECURITY) },
  "openings.lib_set_not_default": { tier: "coordination", citation: slot(`${OWNER_SECURITY} (default set per type)`) },
  "openings.lib_electrified_review": { tier: "coordination", citation: slot("Electrified hardware interface (power, fail state, fire-alarm tie-in)") },
  "openings.lib_fire_door_not_rated": { tier: "life_safety", citation: slot("Closure rating; labelled fire-door construction") },
  "openings.lib_fire_assembly_review": { tier: "life_safety", citation: slot("Listed and labelled fire-door assembly") },
  // Declared: a library set whose closer goes undeclared silences no other gate. rated_door_closer still runs on the
  // door's own set and can fire beside it, so it isn't listed; the shared SELF_CLOSING note keeps the requirement link.
  "openings.lib_fire_closer_unknown": { tier: "life_safety", citation: slot(SELF_CLOSING), notChecked: { standsFor: [] } },
  "openings.lib_fire_smoke_review": { tier: "life_safety", citation: slot("Smoke-control doors (seals, leakage) in smoke separations and corridors") },
  "openings.lib_egress_review": { tier: "life_safety", citation: slot("Exit-door hardware operation (one operation, no key, electrified release)") },
  "openings.lib_accessible_review": { tier: "code", citation: slot("Accessible door hardware (operable parts, opening force, clearances, thresholds)") },
  // Not lib_weathering_review: it still fires when weathering is needed. What goes unchecked is the set's own record.
  "openings.lib_weathering_set_missing": {
    tier: "coordination",
    citation: slot(WEATHERING),
    notChecked: { standsFor: ["openings.lib_weathering_state_unrecorded", "openings.lib_not_assignable", "openings.lib_product_open", "openings.lib_conditional_review"] },
  },
  "openings.lib_weathering_review": { tier: "coordination", citation: slot(`${WEATHERING}; an energy-code air-leakage clause if it is called code`) },
  "openings.lib_conditional_review": { tier: "coordination", citation: slot("No code clause: hardware schedule allowances") },
  "openings.lib_compatibility_review": { tier: "coordination", citation: slot("No code clause: manufacturer preparation and compatibility") },
  "openings.lib_fire_rating_missing": { tier: "life_safety", citation: slot("Closure rating table"), notChecked: { standsFor: [] } },
};

const BASIS: ReadonlyMap<string, RuleBasis> = new Map(Object.entries(RULE_BASIS));

/** A rule's tier, or undefined for a rule this add-on doesn't own. A finding carries its rule's tier: `tierOf(f.rule)`. */
export const tierOf = (rule: string): Tier | undefined => BASIS.get(rule)?.tier;

/** Whether a rule reports a check it couldn't decide. The mark, not the severity, says so: an override can't drop it. */
export const isNotChecked = (rule: string): boolean => BASIS.get(rule)?.notChecked !== undefined;

const TIER_RANK: Readonly<Record<Tier, number>> = { life_safety: 0, code: 1, coordination: 2, cosmetic: 3 };
/** A finding from another add-on has no tier here; it sorts with coordination. */
const UNTIERED_RANK = TIER_RANK.coordination;

/** What the order reads of a finding. */
type Ranked = Pick<Finding, "id" | "rule" | "severity">;

const tierRank = (f: Ranked): number => {
  const t = tierOf(f.rule);
  return t === undefined ? UNTIERED_RANK : TIER_RANK[t];
};

/** Within a tier: decided and failing, then undecided, then a warning a person decides, then other information. */
const standing = (f: Ranked): number => (f.severity === "error" ? 0 : isNotChecked(f.rule) ? 1 : f.severity === "warning" ? 2 : 3);

/**
 * Worst tier first; within a tier, errors, then "not checked", then warnings, then the rest; then by finding id. So an
 * undecided life-safety finding sorts above every warning. The editor's own order stays the engine's (severity first).
 */
export function compareFindings(a: Ranked, b: Ranked): number {
  return tierRank(a) - tierRank(b) || standing(a) - standing(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** A sorted copy. */
export const sortFindings = <F extends Ranked>(findings: readonly F[]): F[] => [...findings].sort(compareFindings);
