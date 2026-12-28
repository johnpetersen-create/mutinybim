/**
 * The gate fixture: a made-up facility on one level. One wall and one hardware set per door (set id
 * HW-<door suffix>), so each change touches one door. Clean doors raise nothing; each miswired door raises
 * exactly one openings finding, one door per rule. Every value is written out. Ratings use the test-only table;
 * exit doors (a supplied occupant load, or batch 12's Designated exit: Yes) use the test-only exit table.
 */
import type { PackSet } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { RULE_IDS, type OpeningsRuleId } from "../../src";
import { apply, door, emptyModel, level, saveSet, setValues, wall, type SetFields } from "../helpers/model";
import { saveExitTable } from "./exit-table";
import { saveTable } from "./rating-table";

/** A gate door's set: every slice-1 field written out; the OP-6 and batch 7 lock fields only where a door has one. */
export type GateSet = Required<Omit<SetFields, "name" | "electrifiedLock" | "egressSide" | "mechanicalLock" | "closingLeaves" | "egressRestraints">> & Pick<SetFields, "electrifiedLock" | "egressSide" | "mechanicalLock" | "closingLeaves" | "egressRestraints">;

export interface GateDoor {
  readonly id: string;
  readonly wallHours: number | null;
  readonly rating: string | null;
  readonly operation: string;
  readonly handing: string | null;
  readonly pair: boolean;
  readonly set: GateSet | null;
  /** OP-7: the occupant load the door serves and its egress direction (exit doors only). */
  readonly exit?: { readonly load: number; readonly egress: string | null; readonly widthMm?: number };
  /** Batch 12: Designated exit (Openings), where a door has one. */
  readonly designated?: boolean;
  /** The one rule a miswired door raises; null for a clean door. */
  readonly expect: OpeningsRuleId | null;
  /** Raw commands that fix a miswired door. */
  readonly fix?: readonly unknown[];
}

const S = (closingDevice: string, latching: string, holdOpen: string, pairHardware: string, handed: string) => ({ closingDevice, latching, holdOpen, pairHardware, handed });
const STD = S("closer", "positive_latch", "none", "none", "non_handed");

export const GATE_DOORS: readonly GateDoor[] = [
  { id: "D-C1", wallHours: null, rating: null, operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: STD, expect: null },
  { id: "D-C2", wallHours: 1, rating: "45 min", operation: "SINGLE_SWING_RIGHT", handing: "RH", pair: false, set: S("closer", "positive_latch", "none", "none", "RH"), expect: null },
  { id: "D-C3", wallHours: 2, rating: "90 min", operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: S("closer", "fire_exit_hardware", "electromagnetic_released", "none", "non_handed"), expect: null },
  { id: "D-C4", wallHours: 2, rating: "90 min", operation: "DOUBLE_DOOR_SINGLE_SWING", handing: null, pair: true, set: S("closer", "fire_exit_hardware", "none", "coordinator", "non_handed"), expect: null },
  { id: "D-C5", wallHours: null, rating: null, operation: "DOUBLE_DOOR_SINGLE_SWING", handing: null, pair: true, set: S("none", "positive_latch", "none", "flush_bolts", "non_handed"), expect: null },
  { id: "D-C6", wallHours: null, rating: null, operation: "DOUBLE_SWING_LEFT", handing: "LH", pair: false, set: S("closer", "none", "none", "none", "non_handed"), expect: null },

  { id: "D-F1", wallHours: 1, rating: null, operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: STD, expect: RULE_IDS.doorRatingMismatch, fix: [setValues(["D-F1"], { "arch.fire_rating": "1 hr" })] },
  { id: "D-F2", wallHours: 1, rating: "45 min", operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: S("none", "positive_latch", "none", "none", "non_handed"), expect: RULE_IDS.closer, fix: [saveSet("HW-F2", { ...STD }, "HW-F2")] },
  { id: "D-F3", wallHours: 2, rating: "90 min", operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: S("closer", "positive_latch", "mechanical", "none", "non_handed"), expect: RULE_IDS.holdOpen, fix: [saveSet("HW-F3", { ...STD }, "HW-F3")] },
  // D-F4's set HW-F4 is saved but not assigned.
  { id: "D-F4", wallHours: null, rating: null, operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: STD, expect: RULE_IDS.hardwareSetMissing, fix: [setValues(["D-F4"], { "openings.hardware_set": "HW-F4" })] },
  { id: "D-F5", wallHours: null, rating: null, operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: S("closer", "positive_latch", "none", "none", "RH"), expect: RULE_IDS.handingMismatch, fix: [saveSet("HW-F5", { ...STD, handed: "LH" }, "HW-F5")] },
  { id: "D-F6", wallHours: null, rating: null, operation: "DOUBLE_DOOR_SINGLE_SWING", handing: null, pair: true, set: STD, expect: RULE_IDS.pairHardwareMissing, fix: [saveSet("HW-F6", { ...STD, pairHardware: "coordinator" }, "HW-F6")] },
  { id: "D-F7", wallHours: null, rating: "45 mn", operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: STD, expect: RULE_IDS.doorRatingUnreadable, fix: [setValues(["D-F7"], { "arch.fire_rating": "45 min" })] },
  { id: "D-F8", wallHours: 3, rating: "90 min", operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: STD, expect: RULE_IDS.ratingNotChecked, fix: [setValues(["W-F8"], { "arch.fire_resistance": 2 })] },

  // OP-7 exit doors. Side +1 swings INWARD.
  { id: "D-C7", wallHours: null, rating: null, operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: STD, expect: null, exit: { load: 60, egress: "INWARD" } },
  { id: "D-F9", wallHours: null, rating: null, operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: STD, expect: RULE_IDS.exitSwingDirection, exit: { load: 60, egress: "OUTWARD" }, fix: [setValues(["D-F9"], { "host.side": -1 })] },
  {
    id: "D-F10",
    wallHours: null,
    rating: null,
    operation: "SINGLE_SWING_LEFT",
    handing: "LH",
    pair: false,
    set: STD,
    expect: RULE_IDS.exitClearWidth,
    exit: { load: 60, egress: "INWARD", widthMm: 800 },
    // There's no resize command for an opening: replace the door with a wider one.
    fix: [
      { type: "delete_elements", ids: ["D-F10"], policy: "refuse" },
      door("D-F10", "W-F10", { "architecture.door_operation": "SINGLE_SWING_LEFT", "architecture.door_handing": "LH", "openings.occupant_load": 60, "openings.egress_direction": "INWARD", "openings.hardware_set": "HW-F10" }, 1000),
    ],
  },
  { id: "D-F11", wallHours: null, rating: null, operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: STD, expect: RULE_IDS.exitNotChecked, exit: { load: 60, egress: null }, fix: [setValues(["D-F11"], { "openings.egress_direction": "INWARD" })] },

  // OP-6 exit doors with an electrified lock: D-C8's fails safe and leaves egress free; D-F12's fails secure and holds it.
  { id: "D-C8", wallHours: null, rating: null, operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: { ...STD, electrifiedLock: "fail_safe", egressSide: "free" }, expect: null, exit: { load: 60, egress: "INWARD" } },
  {
    id: "D-F12",
    wallHours: null,
    rating: null,
    operation: "SINGLE_SWING_LEFT",
    handing: "LH",
    pair: false,
    set: { ...STD, electrifiedLock: "fail_secure", egressSide: "held_when_locked" },
    expect: RULE_IDS.egressBlocked,
    exit: { load: 60, egress: "INWARD" },
    fix: [saveSet("HW-F12", { ...STD, electrifiedLock: "fail_secure", egressSide: "free" }, "HW-F12")],
  },

  // Batch 7 exit doors with a lock that isn't electrified: D-C9's opens in one operation; D-F13's needs a key, a tool or special knowledge.
  { id: "D-C9", wallHours: null, rating: null, operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: { ...STD, mechanicalLock: "one_operation" }, expect: null, exit: { load: 60, egress: "INWARD" } },
  {
    id: "D-F13",
    wallHours: null,
    rating: null,
    operation: "SINGLE_SWING_LEFT",
    handing: "LH",
    pair: false,
    set: { ...STD, mechanicalLock: "key_tool_or_knowledge" },
    // Batch 13: the key case is its own rule (P5 F1).
    expect: RULE_IDS.egressLockKey,
    exit: { load: 60, egress: "INWARD" },
    fix: [saveSet("HW-F13", { ...STD, mechanicalLock: "one_operation" }, "HW-F13")],
  },

  // Batch 10: the fail-safe case is its own warning rule. D-C10's lock fails secure and leaves egress free (so holding
  // its egress side is one change to egress_blocked); D-F14's fails safe and holds it.
  { id: "D-C10", wallHours: null, rating: null, operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: { ...STD, electrifiedLock: "fail_secure", egressSide: "free" }, expect: null, exit: { load: 60, egress: "INWARD" } },
  {
    id: "D-F14",
    wallHours: null,
    rating: null,
    operation: "SINGLE_SWING_LEFT",
    handing: "LH",
    pair: false,
    set: { ...STD, electrifiedLock: "fail_safe", egressSide: "held_when_locked" },
    expect: RULE_IDS.egressHeldFailSafe,
    exit: { load: 60, egress: "INWARD" },
    fix: [saveSet("HW-F14", { ...STD, electrifiedLock: "fail_safe", egressSide: "free" }, "HW-F14")],
  },

  // Batch 12: designated exit doors whose sets list a passive restraint. D-C11's bolt opens with the latch; D-F15's
  // opens separately, so the latch and the bolt take two operations.
  { id: "D-C11", wallHours: null, rating: null, operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: { ...STD, egressRestraints: [{ label: "bolt", release: "with_latch" }] }, expect: null, exit: { load: 60, egress: "INWARD" }, designated: true },
  {
    id: "D-F15",
    wallHours: null,
    rating: null,
    operation: "SINGLE_SWING_LEFT",
    handing: "LH",
    pair: false,
    set: { ...STD, egressRestraints: [{ label: "bolt", release: "separate" }] },
    expect: RULE_IDS.egressSingleMotion,
    exit: { load: 60, egress: "INWARD" },
    designated: true,
    fix: [saveSet("HW-F15", { ...STD, egressRestraints: [{ label: "bolt", release: "with_latch" }] }, "HW-F15")],
  },
  // Batch 13 (P5): one miswired door for each new rule. D-F16's set has no latching and D-F17's pair closes only its
  // active leaf, both in 1-hour walls (the closing claim split three ways); D-F18's lock takes several operations
  // (split from the key case, D-F13); D-F19's operation doesn't say how many leaves it has.
  { id: "D-F16", wallHours: 1, rating: "45 min", operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: S("closer", "none", "none", "none", "non_handed"), expect: RULE_IDS.latching, fix: [saveSet("HW-F16", { ...STD }, "HW-F16")] },
  {
    id: "D-F17",
    wallHours: 1,
    rating: "45 min",
    operation: "DOUBLE_DOOR_SINGLE_SWING",
    handing: null,
    pair: true,
    set: { ...S("closer", "positive_latch", "none", "coordinator", "non_handed"), closingLeaves: "active_leaf_only" },
    expect: RULE_IDS.leafClosing,
    fix: [saveSet("HW-F17", { ...STD, pairHardware: "coordinator", closingLeaves: "each_leaf" }, "HW-F17")],
  },
  {
    id: "D-F18",
    wallHours: null,
    rating: null,
    operation: "SINGLE_SWING_LEFT",
    handing: "LH",
    pair: false,
    set: { ...STD, mechanicalLock: "several_operations" },
    expect: RULE_IDS.egressLockOperation,
    exit: { load: 60, egress: "INWARD" },
    fix: [saveSet("HW-F18", { ...STD, mechanicalLock: "one_operation" }, "HW-F18")],
  },
  { id: "D-F19", wallHours: null, rating: null, operation: "USERDEFINED", handing: "LH", pair: false, set: STD, expect: RULE_IDS.operationNotChecked, fix: [setValues(["D-F19"], { "architecture.door_operation": "SINGLE_SWING_LEFT" })] },
  // Batch 14: the pair check split one claim per rule (Dot's batch 13 check, F1); D-F6 is the pair without pair hardware.
  { id: "D-F20", wallHours: null, rating: null, operation: "SINGLE_SWING_LEFT", handing: "LH", pair: false, set: S("closer", "positive_latch", "none", "coordinator", "non_handed"), expect: RULE_IDS.pairHardwareOnSingle, fix: [saveSet("HW-F20", { ...STD }, "HW-F20")] },
];

export const wallOf = (doorId: string) => doorId.replace(/^D-/, "W-");
export const setOf = (doorId: string) => doorId.replace(/^D-/, "HW-");

/** Every command that builds the facility. */
export function gateCommands(): unknown[] {
  const raws: unknown[] = [level, saveTable(), saveExitTable()];
  GATE_DOORS.forEach((d, i) => {
    raws.push(wall(wallOf(d.id), i, d.wallHours === null ? {} : { values: { "arch.fire_resistance": d.wallHours } }));
    const values: Record<string, unknown> = { "architecture.door_operation": d.operation };
    if (d.rating !== null) values["arch.fire_rating"] = d.rating;
    if (d.handing !== null) values["architecture.door_handing"] = d.handing;
    if (d.exit) {
      values["openings.occupant_load"] = d.exit.load;
      if (d.exit.egress !== null) values["openings.egress_direction"] = d.exit.egress;
    }
    if (d.designated !== undefined) values["openings.egress_door"] = d.designated;
    raws.push(door(d.id, wallOf(d.id), values, d.exit?.widthMm ?? (d.pair ? 1800 : 900)));
    if (d.set) raws.push(saveSet(setOf(d.id), d.set));
    if (d.set && d.expect !== RULE_IDS.hardwareSetMissing) raws.push(setValues([d.id], { "openings.hardware_set": setOf(d.id) }));
  });
  return raws;
}

export function buildGateModel(set: PackSet, modelId = "openings-gate"): ModelState {
  return apply(set, emptyModel(modelId), gateCommands());
}
