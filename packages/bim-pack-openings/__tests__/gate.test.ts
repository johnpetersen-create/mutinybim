/** @jest-environment node */
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { ALL_RULE_IDS, doorHanding, RULE_IDS, type OpeningsRuleId } from "../src";
import { GATE_DOORS, buildGateModel, setOf, wallOf, type GateDoor } from "./fixtures/made-up-openings";
import { apply, saveSet, setValues, openingsSet } from "./helpers/model";

const set = openingsSet();
const R = RULE_IDS;
const base = buildGateModel(set);

function byDoor(m: ModelState): Map<string, string[]> {
  const out = new Map<string, string[]>(GATE_DOORS.map((d) => [d.id, []]));
  // Batch 10 (review): a door missing from the model must not read as a clean door with no findings.
  for (const d of GATE_DOORS) if (m.elements[d.id]?.kind !== "opening") out.get(d.id)!.push("(missing from the model)");
  for (const f of runPackLint(m, set)) {
    if (!f.rule.startsWith("openings.")) continue;
    for (const id of f.elementIds) out.get(id)?.push(f.rule);
  }
  for (const v of out.values()) v.sort();
  return out;
}

const clean = GATE_DOORS.filter((d) => d.expect === null);
const miswired = GATE_DOORS.filter((d) => d.expect !== null);
const fixAll = (m: ModelState) => apply(set, m, miswired.flatMap((d) => d.fix ?? []));

describe("the gate facility", () => {
  const found = byDoor(base);

  it("covers every rule id with exactly one miswired door", () => {
    expect(miswired.map((d) => d.expect).sort()).toStrictEqual([...ALL_RULE_IDS].sort());
  });

  it.each(clean.map((d) => [d.id]))("%s raises no openings finding", (id) => {
    expect(found.get(id)).toStrictEqual([]);
  });

  it.each(miswired.map((d) => [d.id, d.expect]))("%s raises exactly %s", (id, rule) => {
    expect(found.get(id)).toStrictEqual([rule]);
  });

  it.each(miswired.map((d) => [d.id, d]))("fixing %s clears it and touches no other door", (id, d) => {
    const after = byDoor(apply(set, base, (d as GateDoor).fix ?? []));
    for (const other of GATE_DOORS) expect(after.get(other.id)).toStrictEqual(other.id === id ? [] : found.get(other.id));
  });

  it("with every fix, the whole facility has no openings findings", () => {
    const fixed = fixAll(base);
    expect(runPackLint(fixed, set).filter((f) => f.rule.startsWith("openings."))).toStrictEqual([]);
  });

  it("with every fix, every door is still there, and D-F10 (replaced to widen it) is 1000 mm wide with its set", () => {
    const fixed = fixAll(base);
    expect(GATE_DOORS.filter((d) => fixed.elements[d.id]?.kind !== "opening").map((d) => d.id)).toStrictEqual([]);
    const f10 = fixed.elements["D-F10"] as { width?: number; values?: Record<string, unknown> };
    expect([f10.width, f10.values?.["openings.hardware_set"]]).toStrictEqual([1000, "HW-F10"]);
  });

  it("a fix that dropped a door would fail the clean check", () => {
    const dropped = apply(set, fixAll(base), [{ type: "delete_elements", ids: ["D-F10"], policy: "refuse" }]);
    expect(byDoor(dropped).get("D-F10")).toStrictEqual(["(missing from the model)"]);
  });
});

/**
 * Single changes on a clean door that should raise exactly one rule there and nowhere else, tried in order (each
 * candidate is one change); a string says why there's none. Review fix: more than one candidate per rule, so a
 * cell isn't logged N/A when another single change would do.
 */
type Mutation = (d: GateDoor, m: ModelState) => readonly (readonly unknown[])[] | string;

const opposite: Readonly<Record<string, string>> = { LH: "RH", RH: "LH", LHR: "RHR", RHR: "LHR" };

const MUTATIONS: Readonly<Record<OpeningsRuleId, Mutation>> = {
  [R.doorRatingMismatch]: (d) => [d.wallHours !== null ? [setValues([d.id], { "arch.fire_rating": "20 min" })] : [setValues([wallOf(d.id)], { "arch.fire_resistance": 1 })]],
  // Batch 13 (P5 F1): the closing claim is three rules. A rated rating on an unrated door with no closer (or no
  // latching) is one change too.
  [R.closer]: (d) => [...(d.set!.closingDevice === "none" ? [] : [[saveSet(setOf(d.id), { ...d.set!, closingDevice: "none" }, setOf(d.id))]]), [setValues([d.id], { "arch.fire_rating": "45 min" })]],
  [R.latching]: (d) =>
    JSON.stringify(d.set!.egressRestraints ?? []).includes("with_latch")
      ? "its restraint opens with the latch, so the set can't lose latching alone"
      : [...(d.set!.latching === "none" ? [] : [[saveSet(setOf(d.id), { ...d.set!, latching: "none" }, setOf(d.id))]]), [setValues([d.id], { "arch.fire_rating": "45 min" })]],
  // Batch 9: on a pair with a closer, closing only the active leaf.
  [R.leafClosing]: (d) => (d.pair && d.set!.closingDevice !== "none" ? [[saveSet(setOf(d.id), { ...d.set!, closingLeaves: "active_leaf_only" }, setOf(d.id))]] : "needs a pair with a closer"),
  [R.holdOpen]: (d) => [[saveSet(setOf(d.id), { ...d.set!, holdOpen: "mechanical" }, setOf(d.id))]],
  [R.hardwareSetMissing]: (d) => [[setValues([d.id], { "openings.hardware_set": null })]],
  [R.handingMismatch]: (d, m) => {
    const h = withPackSet(set, () => doorHanding(m.elements, m.elements[d.id]!));
    return [[saveSet(setOf(d.id), { ...d.set!, handed: h === null ? "LH" : (opposite[h] ?? "LH") }, setOf(d.id))]];
  },
  // Batch 14: the pair check is two rules (Dot's batch 13 check, F1). Either the set's pair hardware or the door's leaves change.
  [R.pairHardwareMissing]: (d) =>
    d.pair
      ? [[saveSet(setOf(d.id), { ...d.set!, pairHardware: "none" }, setOf(d.id))]]
      : [[setValues([d.id], { "architecture.door_operation": "DOUBLE_DOOR_SINGLE_SWING" })]],
  [R.pairHardwareOnSingle]: (d) =>
    d.pair
      ? [[setValues([d.id], { "architecture.door_operation": "SINGLE_SWING_LEFT" })]]
      : [[saveSet(setOf(d.id), { ...d.set!, pairHardware: "coordinator" }, setOf(d.id))]],
  [R.doorRatingUnreadable]: (d) => [[setValues([d.id], { "arch.fire_rating": "45-minute" })]],
  [R.ratingNotChecked]: (d) => [[setValues([wallOf(d.id)], { "arch.fire_resistance": 3 })], [setValues([wallOf(d.id)], { "arch.fire_rating": "test text" })]],
  [R.exitSwingDirection]: (d) => (d.exit?.egress ? [[setValues([d.id], { "openings.egress_direction": d.exit.egress === "INWARD" ? "OUTWARD" : "INWARD" })]] : "needs an occupant load and an egress direction"),
  [R.exitClearWidth]: (d) => [[setValues([d.id], { "openings.occupant_load": 150 })]],
  [R.exitNotChecked]: (d) =>
    d.exit
      ? [[setValues([d.id], { "openings.egress_direction": null })]]
      : // Batch 10 (review): a load of 0 doesn't read, a single change that works even on a door that swings both ways.
        [[setValues([d.id], { "openings.occupant_load": 60 })], [setValues([d.id], { "openings.occupant_load": 0 })]],
  [R.egressBlocked]: (d) =>
    d.exit ? [[saveSet(setOf(d.id), { ...d.set!, electrifiedLock: "fail_secure", egressSide: "held_when_locked" }, setOf(d.id))]] : "needs an occupant load and a fail-secure lock that holds the egress side",
  [R.egressHeldFailSafe]: (d) =>
    d.exit ? [[saveSet(setOf(d.id), { ...d.set!, electrifiedLock: "fail_safe", egressSide: "held_when_locked" }, setOf(d.id))]] : "needs an occupant load and a fail-safe lock that holds the egress side",
  [R.egressLockOperation]: (d) =>
    d.exit ? [[saveSet(setOf(d.id), { ...d.set!, mechanicalLock: "several_operations" }, setOf(d.id))]] : "needs an occupant load and a lock that takes more than one operation",
  [R.egressLockKey]: (d) =>
    d.exit ? [[saveSet(setOf(d.id), { ...d.set!, mechanicalLock: "key_tool_or_knowledge" }, setOf(d.id))]] : "needs an occupant load and a lock that needs a key, a tool or special knowledge",
  [R.egressSingleMotion]: (d) =>
    d.exit || d.designated ? [[saveSet(setOf(d.id), { ...d.set!, egressRestraints: [{ label: "bolt", release: "separate" }] }, setOf(d.id))]] : "needs an exit door and a restraint released separately from the latch",
  // Batch 13 (P5 F4). On an exit door whose load needs the swing checked, an unknown operation also raises exit_not_checked.
  [R.operationNotChecked]: (d) => [[setValues([d.id], { "architecture.door_operation": "USERDEFINED" })]],
};

/** The cells no single change can raise alone, each for the reason the verbose log gives. */
// Unrated doors in unrated walls need two changes for the rated-door rules; doors with no exit values need two
// for the swing rule; a load of 150 on a door with no egress direction also raises "not checked"; rating D-C5's or
// D-C6's wall also trips closing (D-C5's set has no closer, D-C6's no latching); D-C6 swings both ways, so a load of 60 alone raises nothing (a load of 0 does: it doesn't read).
// OP-6 and batches 7 and 10: a door with no occupant load needs a load and a lock for any egress rule.
// Batch 12: likewise an exit designation (or a load) and a separately released restraint for egress_single_motion;
// D-C11, a designated exit door, is unrated like D-C7 to D-C10.
// Batch 13: the closing claim is three rules, so each rated-door N/A above is now three (closer, latching, leaves), and
// the leaves need a pair with a closer (only D-C4 has one). D-C5's set has no closer and D-C6's no latching, so rating
// either door trips the other closing rule too. On an exit door (D-C7 to D-C11) an unknown operation also stops the
// swing check, so door_operation_not_checked needs two changes there; D-C11's restraint opens with the latch, so its
// set can't lose latching alone.
const EXPECTED_NA: readonly string[] = [
  "D-C1 × openings.rated_door_closer",
  "D-C1 × openings.rated_door_latching",
  "D-C1 × openings.rated_door_leaf_closing",
  "D-C1 × openings.rated_door_hold_open",
  "D-C1 × openings.exit_swing_direction",
  "D-C1 × openings.exit_clear_width",
  "D-C1 × openings.egress_blocked",
  "D-C1 × openings.egress_lock_operation",
  "D-C1 × openings.egress_lock_key",
  "D-C1 × openings.egress_held_fail_safe",
  "D-C1 × openings.egress_single_motion",
  "D-C2 × openings.rated_door_leaf_closing",
  "D-C2 × openings.exit_swing_direction",
  "D-C2 × openings.exit_clear_width",
  "D-C2 × openings.egress_blocked",
  "D-C2 × openings.egress_lock_operation",
  "D-C2 × openings.egress_lock_key",
  "D-C2 × openings.egress_held_fail_safe",
  "D-C2 × openings.egress_single_motion",
  "D-C3 × openings.rated_door_leaf_closing",
  "D-C3 × openings.exit_swing_direction",
  "D-C3 × openings.exit_clear_width",
  "D-C3 × openings.egress_blocked",
  "D-C3 × openings.egress_lock_operation",
  "D-C3 × openings.egress_lock_key",
  "D-C3 × openings.egress_held_fail_safe",
  "D-C3 × openings.egress_single_motion",
  "D-C4 × openings.exit_swing_direction",
  "D-C4 × openings.exit_clear_width",
  "D-C4 × openings.egress_blocked",
  "D-C4 × openings.egress_lock_operation",
  "D-C4 × openings.egress_lock_key",
  "D-C4 × openings.egress_held_fail_safe",
  "D-C4 × openings.egress_single_motion",
  "D-C5 × openings.door_rating_mismatch",
  "D-C5 × openings.rated_door_latching",
  "D-C5 × openings.rated_door_leaf_closing",
  "D-C5 × openings.rated_door_hold_open",
  "D-C5 × openings.exit_swing_direction",
  "D-C5 × openings.exit_clear_width",
  "D-C5 × openings.egress_blocked",
  "D-C5 × openings.egress_lock_operation",
  "D-C5 × openings.egress_lock_key",
  "D-C5 × openings.egress_held_fail_safe",
  "D-C5 × openings.egress_single_motion",
  "D-C6 × openings.door_rating_mismatch",
  "D-C6 × openings.rated_door_closer",
  "D-C6 × openings.rated_door_leaf_closing",
  "D-C6 × openings.rated_door_hold_open",
  "D-C6 × openings.exit_swing_direction",
  "D-C6 × openings.egress_blocked",
  "D-C6 × openings.egress_lock_operation",
  "D-C6 × openings.egress_lock_key",
  "D-C6 × openings.egress_held_fail_safe",
  "D-C6 × openings.egress_single_motion",
  "D-C7 × openings.rated_door_closer",
  "D-C7 × openings.rated_door_latching",
  "D-C7 × openings.rated_door_leaf_closing",
  "D-C7 × openings.rated_door_hold_open",
  "D-C7 × openings.door_operation_not_checked",
  "D-C8 × openings.rated_door_closer",
  "D-C8 × openings.rated_door_latching",
  "D-C8 × openings.rated_door_leaf_closing",
  "D-C8 × openings.rated_door_hold_open",
  "D-C8 × openings.door_operation_not_checked",
  "D-C9 × openings.rated_door_closer",
  "D-C9 × openings.rated_door_latching",
  "D-C9 × openings.rated_door_leaf_closing",
  "D-C9 × openings.rated_door_hold_open",
  "D-C9 × openings.door_operation_not_checked",
  "D-C10 × openings.rated_door_closer",
  "D-C10 × openings.rated_door_latching",
  "D-C10 × openings.rated_door_leaf_closing",
  "D-C10 × openings.rated_door_hold_open",
  "D-C10 × openings.door_operation_not_checked",
  "D-C11 × openings.rated_door_closer",
  "D-C11 × openings.rated_door_latching",
  "D-C11 × openings.rated_door_leaf_closing",
  "D-C11 × openings.rated_door_hold_open",
  "D-C11 × openings.door_operation_not_checked",
];

describe("mutation proof: one change per rule on a clean door", () => {
  const fixed = fixAll(base);
  const named: ReadonlyArray<readonly [OpeningsRuleId, string, readonly unknown[]]> = [
    [R.doorRatingMismatch, "D-C2", [setValues(["D-C2"], { "arch.fire_rating": "20 min" })]],
    [R.closer, "D-C2", [saveSet("HW-C2", { closingDevice: "none", handed: "RH" }, "HW-C2")]],
    [R.latching, "D-C2", [saveSet("HW-C2", { latching: "none", handed: "RH" }, "HW-C2")]],
    [R.leafClosing, "D-C4", [saveSet("HW-C4", { latching: "fire_exit_hardware", pairHardware: "coordinator", closingLeaves: "active_leaf_only" }, "HW-C4")]],
    [R.holdOpen, "D-C3", [saveSet("HW-C3", { latching: "fire_exit_hardware", holdOpen: "mechanical" }, "HW-C3")]],
    [R.hardwareSetMissing, "D-C1", [setValues(["D-C1"], { "openings.hardware_set": null })]],
    [R.handingMismatch, "D-C2", [setValues(["D-C2"], { "architecture.door_handing": "LH" })]],
    [R.pairHardwareMissing, "D-C5", [saveSet("HW-C5", { closingDevice: "none", pairHardware: "none" }, "HW-C5")]],
    [R.pairHardwareOnSingle, "D-C1", [saveSet("HW-C1", { pairHardware: "coordinator" }, "HW-C1")]],
    [R.doorRatingUnreadable, "D-C2", [setValues(["D-C2"], { "arch.fire_rating": "45-minute" })]],
    [R.ratingNotChecked, "D-C2", [setValues(["W-C2"], { "arch.fire_resistance": 3 })]],
    [R.exitSwingDirection, "D-C7", [setValues(["D-C7"], { "openings.egress_direction": "OUTWARD" })]],
    [R.exitClearWidth, "D-C7", [setValues(["D-C7"], { "openings.occupant_load": 150 })]],
    [R.exitNotChecked, "D-C7", [setValues(["D-C7"], { "openings.egress_direction": null })]],
    [R.egressBlocked, "D-C10", [saveSet("HW-C10", { electrifiedLock: "fail_secure", egressSide: "held_when_locked" }, "HW-C10")]],
    [R.egressHeldFailSafe, "D-C8", [saveSet("HW-C8", { electrifiedLock: "fail_safe", egressSide: "held_when_locked" }, "HW-C8")]],
    [R.egressLockOperation, "D-C9", [saveSet("HW-C9", { mechanicalLock: "several_operations" }, "HW-C9")]],
    [R.egressLockKey, "D-C9", [saveSet("HW-C9", { mechanicalLock: "key_tool_or_knowledge" }, "HW-C9")]],
    [R.operationNotChecked, "D-C1", [setValues(["D-C1"], { "architecture.door_operation": "USERDEFINED" })]],
    [R.egressSingleMotion, "D-C11", [saveSet("HW-C11", { egressRestraints: [{ label: "bolt", release: "separate" }] }, "HW-C11")]],
  ];

  it("names one mutation for each rule", () => {
    expect(named.map(([r]) => r).sort()).toStrictEqual([...ALL_RULE_IDS].sort());
  });

  it.each(named.map(([rule, id, raws]) => [rule, id, raws]))("%s on %s", (rule, id, raws) => {
    const after = byDoor(apply(set, fixed, raws as unknown[]));
    for (const d of GATE_DOORS) expect([d.id, after.get(d.id)]).toStrictEqual([d.id, d.id === id ? [rule] : []]);
  });

  it("the wider matrix: each clean door against each rule, where one change suffices", () => {
    const lines: string[] = [];
    const na: string[] = [];
    const hits = new Map<string, number>(ALL_RULE_IDS.map((r) => [r, 0]));
    for (const d of clean) {
      for (const rule of ALL_RULE_IDS) {
        const candidates = MUTATIONS[rule](d, fixed);
        if (typeof candidates === "string") {
          lines.push(`${d.id} × ${rule}: N/A (${candidates})`);
          na.push(`${d.id} × ${rule}`);
          continue;
        }
        const tried: string[] = [];
        let ok = false;
        for (const raws of candidates) {
          const after = byDoor(apply(set, fixed, raws));
          const own = after.get(d.id) ?? [];
          const others = GATE_DOORS.filter((o) => o.id !== d.id && (after.get(o.id) ?? []).length > 0).map((o) => o.id);
          if (own.length === 1 && own[0] === rule && others.length === 0) {
            ok = true;
            break;
          }
          tried.push(`[${own.join(", ")}]${others.length ? ` and touches ${others.join(", ")}` : ""}`);
        }
        if (ok) {
          hits.set(rule, (hits.get(rule) ?? 0) + 1);
          lines.push(`${d.id} × ${rule}: ok`);
        } else {
          lines.push(`${d.id} × ${rule}: N/A (each single change raises ${tried.join(" or ")}; needs two changes)`);
          na.push(`${d.id} × ${rule}`);
        }
      }
    }
    process.stdout.write(`gate mutation matrix (clean doors × rules):\n${lines.join("\n")}\n`);
    for (const rule of ALL_RULE_IDS) expect([rule, (hits.get(rule) ?? 0) > 0]).toStrictEqual([rule, true]);
    // Review fix: the N/A cells are pinned, so a cell that used to pass can't quietly turn into an N/A.
    expect(na).toStrictEqual(EXPECTED_NA);
  });
});
