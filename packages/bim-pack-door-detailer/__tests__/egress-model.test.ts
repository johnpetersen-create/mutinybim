/**
 * @jest-environment node
 *
 * door_detailer.egress_model on made-up doors: one door D-1 in a made-up wall, hardware set HW-1 (Openings) and its
 * detailing (this add-on). A golden door fires, a near miss stays clean, each STR-1 fault flips one field and the
 * finding names that fault's property with the shortest steps. Nothing here describes a real door or product.
 */
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { checkDoor, EGRESS_MODEL_RULES, RULE_IDS, str1Verdict, STR1_DESIGN } from "../src";
import { apply, detailerSet, door, emptyModel, level, refusal, saveDetailing, saveSet, setValues, wall, withElement } from "./helpers/model";

const set = detailerSet();
const OURS = new Set<string>(Object.values(RULE_IDS));

interface Build {
  readonly set?: Record<string, string | undefined>;
  readonly detailing?: Record<string, unknown> | null;
  readonly values?: Record<string, unknown>;
}

function model({ set: s = {}, detailing = {}, values = {} }: Build = {}): ModelState {
  return apply(set, emptyModel("door-detailer-egress"), [
    level,
    wall("W-1", 0),
    door("D-1", "W-1", values),
    saveSet("HW-1", s),
    ...(detailing === null ? [] : [saveDetailing("HW-1", detailing)]),
    setValues(["D-1"], { "openings.hardware_set": "HW-1" }),
  ]);
}

const ours = (m: ModelState) => runPackLint(m, set).filter((f) => OURS.has(f.rule));

describe("door_detailer.egress_model", () => {
  it("golden door fires: an outside plate wired to the exit-request input releases the strike without a card", () => {
    const out = ours(model({ detailing: { outsidePlate: "exit_request_input" } }));
    expect(out.map((f) => [f.rule, f.severity, f.elementIds])).toEqual([[RULE_IDS.egressModel, "error", ["D-1"]]]);
    expect(out[0]!.message).toBe("D-1: STR-1 model fails AuthorizedRelease (strike released without a card or inside exit) in 2 steps: outside plate, controller releases strike; set HW-1.");
  });

  it("near miss stays clean: the same door and set as designed (no outside plate, switch on the exit-request input)", () => {
    expect(ours(model())).toEqual([]);
    expect(ours(model({ detailing: { outsidePlate: "none", strikeTimeTicks: 8, entryWindowTicks: 3, exitUnlockTicks: 6 } }))).toEqual([]);
  });

  it.each([
    // A nuisance alarm, not an egress failure: forced_door_alarm's warning (#338), never egress_model's error.
    ["wrong-rex-input", { detailing: { exitSwitchInput: "other_input" } }, RULE_IDS.forcedDoorAlarm, "D-1: STR-1 model fails NoFalseForcedDoorAlarm (forced-door alarm on a normal exit) in 1 step: inside exit; set HW-1."],
    ["outside-to-rex", { detailing: { outsidePlate: "exit_request_input" } }, RULE_IDS.egressModel, "D-1: STR-1 model fails AuthorizedRelease (strike released without a card or inside exit) in 2 steps: outside plate, controller releases strike; set HW-1."],
    ["wrong-inside-lock", { set: { egressSide: "held_when_locked" } }, RULE_IDS.egressModel, "D-1: STR-1 model fails FreeEgress (no free exit from inside) in its starting state; set HW-1 (+1 more)."],
  ] as const)("%s, wired through the add-on's fields, is named with its shortest steps", (_, build, rule, message) => {
    expect(ours(model(build as Build)).map((f) => [f.rule, f.message])).toEqual([[rule, message]]);
  });

  it("flipping one wiring toggle on the saved detailing turns the door red, and flipping it back clears it", () => {
    const clean = model();
    const red = apply(set, clean, [saveDetailing("HW-1", { outsidePlate: "exit_request_input" }, "HW-1")]);
    const back = apply(set, red, [saveDetailing("HW-1", { outsidePlate: "none" }, "HW-1")]);
    expect([ours(clean).length, ours(red).map((f) => f.rule), ours(back).length]).toEqual([0, [RULE_IDS.egressModel], 0]);
  });

  it("the finding's other broken properties are the verdict's, shortest first, ties in design.cfg's order", () => {
    const v = str1Verdict({ ...STR1_DESIGN, ElectrifiedInside: true });
    expect(v.violations.map((x) => [x.property, x.trace.length])).toEqual([["FreeEgress", 1], ["FireEgress", 2]]);
    const fs = str1Verdict({ ...STR1_DESIGN, StrikeFailSecure: false });
    expect(fs.violations.map((x) => x.property)).toEqual(["SecureAtRest", "AuthorizedRelease", "FailSecureOnPowerLoss"]);
  });

  it("a set without a detailing is not this add-on's door", () => {
    expect(ours(model({ detailing: null, set: { egressSide: "held_when_locked" } }))).toEqual([]);
  });

  it("every message fits under lint's 160 characters with a 40-character mark and set id", () => {
    const longId = "HW-".padEnd(40, "x");
    const m = apply(set, model(), [
      saveSet(longId, { egressSide: "held_when_locked" }),
      saveDetailing(longId, { outsidePlate: "exit_request_input", exitSwitchInput: "other_input" }),
      setValues(["D-1"], { "openings.hardware_set": longId }),
    ]);
    const el = m.elements["D-1"]!;
    const marked = withElement(m, { ...el, mark: "D-".padEnd(40, "y") } as typeof el);
    for (const f of ours(marked)) expect(f.message.length).toBeLessThanOrEqual(160);
  });
});

describe("door_detailer.model_not_checked", () => {
  it.each([
    ["no electrified lock", { set: { electrifiedLock: "none", egressSide: undefined } }, "the set has no electrified lock for the strike"],
    ["electrified lock left out", { set: { electrifiedLock: undefined, egressSide: undefined } }, "the set has no electrified lock for the strike"],
    ["no latch", { set: { latching: "none" } }, "the set has no latch for the strike to hold"],
    ["a powered operator", { set: { closingDevice: "operator" } }, "a powered operator isn't part of STR-1"],
    ["a lock needing a key", { set: { mechanicalLock: "key_tool_or_knowledge" } }, "STR-1 assumes a free inside lever; the set's lock isn't"],
    ["a separately released bolt", { set: { egressRestraints: [{ label: "bolt", release: "separate" }] } }, `STR-1 doesn't model the set's separately released restraint "bolt"`],
    ["a pair", { values: { "architecture.door_operation": "DOUBLE_DOOR_DOUBLE_SWING" } }, "the door is a pair; STR-1 models one leaf"],
    // #877 review: STR-1 drives its strike energize-to-release and the detailing can't say the output is fail-safe, so a
    // set specified fail-safe is not checked; it used to read as the wrong-strike-mode fault (an error on egress).
    ["a fail-safe lock", { set: { electrifiedLock: "fail_safe" } }, "STR-1 models a fail-secure strike; the set's lock is fail-safe"],
    // #877 review: one leaf that isn't a swinging leaf on a stop used to be checked as STR-1, and could pass.
    ...(["SLIDING_TO_LEFT", "SLIDING_TO_RIGHT", "FOLDING_TO_LEFT", "FOLDING_TO_RIGHT", "DOUBLE_SWING_LEFT", "DOUBLE_SWING_RIGHT"] as const).map(
      (op) => [`a ${op} door`, { values: { "architecture.door_operation": op } }, "the door's operation isn't one STR-1 models"] as const,
    ),
  ] as const)("%s: a warning that names why, never a silent pass", (_, build, reason) => {
    const out = ours(model(build as Build));
    expect(out.map((f) => [f.rule, f.severity, f.message])).toEqual([[RULE_IDS.modelNotChecked, "warning", `D-1: modelled opening not checked: ${reason} (set HW-1).`]]);
  });

  it("a stored detailing the schema can't read is reported, not ignored", () => {
    const m = model();
    const [id, el] = Object.entries(m.elements).find(([, e]) => (e as { entry?: { type?: string } }).entry?.type === "door_detailer.detailing")!;
    const broken = withElement(m, { ...el, entry: { ...(el as unknown as { entry: object }).entry, outsidePlate: "maybe" } } as unknown as typeof el);
    expect(id).toBeTruthy();
    expect(ours(broken).map((f) => f.message)).toEqual(["D-1: modelled opening not checked: its detailing record can't be read (set HW-1)."]);
  });

  it("exactly one rule can speak for an STR-1 door (fire_reentry is STA-1's alone)", () => {
    for (const build of [{}, { detailing: { outsidePlate: "exit_request_input" } }, { set: { latching: "none" } }, { detailing: null }] as Build[]) {
      expect(ours(model(build)).length).toBeLessThanOrEqual(1);
    }
  });
});

describe("the detailing record", () => {
  it("refuses unknown fields, unknown openings and timers outside 1..20 ticks", () => {
    const m = model();
    expect(refusal(set, m, saveDetailing("HW-2", { extra: true }))).not.toBeNull();
    expect(refusal(set, m, saveDetailing("HW-2", { opening: "LE-1" }))).not.toBeNull();
    expect(refusal(set, m, saveDetailing("HW-2", { strikeTimeTicks: 0 }))).not.toBeNull();
    expect(refusal(set, m, saveDetailing("HW-2", { exitUnlockTicks: 21 }))).not.toBeNull();
    expect(refusal(set, m, saveDetailing("HW-2", { entryWindowTicks: 20 }))).toBeNull();
  });

  it("applies only to the set whose id it spells exactly; another spelling is reported, not attached", () => {
    const m = apply(set, model({ detailing: null }), [saveDetailing("hw-1", { outsidePlate: "exit_request_input" })]);
    expect(withPackSet(set, () => checkDoor(m.elements, m.elements["D-1"]!))).toEqual({ s: "not_checked", setId: "HW-1", reason: "its detailing is saved as hw-1, not the set's id HW-1" });
  });

  it("the rules are read-only: linting leaves the model untouched", () => {
    const m = model({ detailing: { outsidePlate: "exit_request_input" } });
    const before = JSON.stringify(m);
    runPackLint(m, set);
    expect(JSON.stringify(m)).toBe(before);
    expect(EGRESS_MODEL_RULES.map((r) => r.id)).toEqual([RULE_IDS.egressModel, RULE_IDS.modelNotChecked]);
  });
});
