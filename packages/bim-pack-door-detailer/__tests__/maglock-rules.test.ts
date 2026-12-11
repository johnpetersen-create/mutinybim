/**
 * @jest-environment node
 *
 * MAG-1 through the rules, on a made-up door: D-1 in a made-up wall, hardware set HW-1 (Openings: a fail-safe
 * electrified lock that holds the egress side) and its detailing (this add-on: the exit sensor in the lock's power,
 * the exit button breaking lock power, the fire relay cutting main and standby). The design wiring stays clean, each
 * fault a field can reach is named with its shortest steps, and a set or detailing MAG-1 can't be read as is a
 * model_not_checked warning with its reason.
 *
 * The last block shows how MAG-1 answers Openings' openings.egress_held_fail_safe warning ("until release paths are
 * modelled") without touching that rule: the warning stays Openings' own, and on the same exit door the detailer
 * either stays silent (the release paths are modelled and hold in every state) or reports the wiring fault.
 * Synthetic generic openings only; nothing here describes a real door, product or place.
 */
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { checkDoor, MAG1_DESIGN, RULE_IDS } from "../src";
import { apply, detailerSet, door, emptyModel, level, refusal, saveDetailing, saveSet, setValues, wall } from "./helpers/model";

const set = detailerSet();
const OURS = new Set<string>(Object.values(RULE_IDS));
const E = RULE_IDS.egressModel;
const N = RULE_IDS.modelNotChecked;
const HELD_FAIL_SAFE = "openings.egress_held_fail_safe";

type Fields = Record<string, unknown>;
interface Build {
  readonly set?: Record<string, string | undefined>;
  readonly detailing?: Fields;
  readonly values?: Record<string, unknown>;
  readonly opening?: string;
}

/** MAG-1 as designed: a fail-safe lock holding both sides, the exit sensor wired into the lock's own power. */
const DESIGN_SET = { electrifiedLock: "fail_safe", egressSide: "held_when_locked" } as const;
const DESIGN_DETAILING: Fields = { opening: "MAG-1", exitSwitchInput: "lock_power" };

function model({ set: s = {}, detailing = {}, values = {}, opening }: Build = {}): ModelState {
  return apply(set, emptyModel("door-detailer-mag1"), [
    level,
    wall("W-1", 0),
    door("D-1", "W-1", values),
    saveSet("HW-1", { ...DESIGN_SET, ...s }),
    saveDetailing("HW-1", { ...DESIGN_DETAILING, ...(opening ? { opening } : {}), ...detailing }),
    setValues(["D-1"], { "openings.hardware_set": "HW-1" }),
  ]);
}

const ours = (m: ModelState) => runPackLint(m, set).filter((f) => OURS.has(f.rule));
const findings = (m: ModelState) => ours(m).map((f) => [f.rule, f.message]);
const notChecked = (reason: string) => [[N, `D-1: modelled opening not checked: ${reason} (set HW-1).`]];

describe("MAG-1 through the rules", () => {
  it("the design wiring stays clean, with its defaults left out or written in, and at other timers within its limits", () => {
    expect(ours(model())).toEqual([]);
    const explicit: Fields = { fireRelayCuts: "lock_power", pushButtonCuts: "lock_power", sensorRelayMode: "fail_safe", strikeTimeTicks: 2, sensorHoldTicks: 2, pushButtonHoldTicks: 60 };
    expect(ours(model({ detailing: explicit }))).toEqual([]);
    expect(ours(model({ detailing: { strikeTimeTicks: 4, sensorHoldTicks: 3, pushButtonHoldTicks: 6 } }))).toEqual([]);
  });

  it("the rules explore design.cfg's constants", () => {
    const m = model();
    const check = withPackSet(set, () => checkDoor(m.elements, m.elements["D-1"]!));
    expect(check.s === "checked" && [check.verdict.opening, check.verdict.constants, check.verdict.distinct, check.verdict.violations]).toEqual(["MAG-1", MAG1_DESIGN, 35_184, []]);
  });

  it("refuses a separate one-operation mechanical lock (F1)", () => {
    const m = model({ set: { mechanicalLock: "one_operation" } });
    const reason = "MAG-1 doesn't model the set's separate mechanical lock";
    expect(withPackSet(set, () => checkDoor(m.elements, m.elements["D-1"]!))).toEqual({ s: "not_checked", setId: "HW-1", reason });
    expect(ours(m)).toEqual([expect.objectContaining({ rule: N, severity: "warning", elementIds: ["D-1"],
      message: `D-1: modelled opening not checked: ${reason} (set HW-1).` })]);
  });

  it("a pair is not checked: MAG-1 models one leaf", () => {
    expect(findings(model({ values: { "architecture.door_operation": "DOUBLE_DOOR_DOUBLE_SWING" } }))).toEqual(notChecked("the door is a pair; MAG-1 models one leaf"));
  });

  it.each([
    ["no electrified lock", { set: { electrifiedLock: "none", egressSide: undefined } }, "the set has no electrified lock for the mag lock"],
    ["a fail-secure lock", { set: { electrifiedLock: "fail_secure" } }, "MAG-1 models a fail-safe mag lock; the set's lock is fail-secure"],
    ["a free egress side", { set: { egressSide: "free" } }, "the mag lock holds the leaf on both sides; the set says its egress side is free"],
    ["a powered operator", { set: { closingDevice: "operator" } }, "a powered operator isn't part of MAG-1"],
    ["a lock needing a key", { set: { mechanicalLock: "key_tool_or_knowledge" } }, "MAG-1 assumes no other lock holds the egress side; the set's lock does"],
    ["a separately released bolt", { set: { egressRestraints: [{ label: "bolt", release: "separate" }] } }, `MAG-1 doesn't model the set's separately released restraint "bolt"`],
    ["an outside plate", { detailing: { outsidePlate: "exit_request_input" } }, "MAG-1 has no outside plate"],
    ["the sensor on the exit-request input", { detailing: { exitSwitchInput: "exit_request_input" } }, "MAG-1 models the exit sensor in lock power or on an indication input only"],
    ["a fire relay on a controller input", { detailing: { fireRelayCuts: "controller_input" } }, "MAG-1 models the fire relay cutting lock power or the main supply only"],
    ["a card grant past 4 ticks", { detailing: { strikeTimeTicks: 8 } }, "MAG-1 checks a card grant of at most 4 ticks; the detailing's strikeTimeTicks is 8"],
    ["an entry window", { detailing: { entryWindowTicks: 2 } }, "the detailing's entryWindowTicks doesn't apply to MAG-1"],
    ["an exit unlock time", { detailing: { exitUnlockTicks: 4 } }, "the detailing's exitUnlockTicks doesn't apply to MAG-1"],
    ["a power transfer", { detailing: { powerTransfer: "ept" } }, "the detailing's powerTransfer doesn't apply to MAG-1"],
    ["a lockdown field", { detailing: { cardDuringLockdown: "refused" } }, "the detailing's cardDuringLockdown doesn't apply to MAG-1"],
  ] as const)("%s: a warning that names why, never a silent pass", (_, build, reason) => {
    expect(findings(model(build as Build))).toEqual(notChecked(reason));
  });
});

describe("MAG-1: each fault a field can reach is named with its shortest steps", () => {
  it.each([
    // TLC's case checks PIRRelease alone. With every design check, losing the sensor's power also leaves the lock held
    // (the sensor's fail-safe release never reaches the coil): one step too, and design.cfg lists it first.
    ["rex-wrong-input", { detailing: { exitSwitchInput: "other_input" } }, "D-1: MAG-1 model fails SensorLossRelease (mag lock holds when the exit sensor loses power) in 1 step: exit sensor power off; set HW-1 (+1 more)."],
    ["button-bypassed", { detailing: { pushButtonCuts: "controller_input" } }, "D-1: MAG-1 model fails FreeEgress (the exit button doesn't free the door from inside) in its starting state; set HW-1 (+1 more)."],
    ["fire-wrong-side", { detailing: { fireRelayCuts: "main_supply_only" } }, "D-1: MAG-1 model fails FireRelease (mag lock stays powered in a fire alarm) in 1 step: fire alarm; set HW-1."],
    ["sensor-fail-secure", { detailing: { sensorRelayMode: "fail_secure" } }, "D-1: MAG-1 model fails SensorLossRelease (mag lock holds when the exit sensor loses power) in 1 step: exit sensor power off; set HW-1."],
  ] as const)("%s", (_, build, message) => {
    const out = ours(model(build as Build));
    expect(out.map((f) => [f.rule, f.message])).toEqual([[E, message]]);
    expect(out.every((f) => f.severity === "error" && f.elementIds.join() === "D-1")).toBe(true);
  });

  it("with the sensor on an indication input, the +1 is PIRRelease: a detection leaves the lock powered, in 1 step", () => {
    const m = model({ detailing: { exitSwitchInput: "other_input" } });
    const check = withPackSet(set, () => checkDoor(m.elements, m.elements["D-1"]!));
    expect(check.s === "checked" && check.verdict.violations.map((v) => [v.property, v.trace.map((s) => s.action)])).toEqual([
      ["SensorLossRelease", [null, "SensorLoss"]],
      ["PIRRelease", [null, "Motion"]],
    ]);
  });

  it("each detailing fault gives the constants of its TLC case: one switch flipped from design.cfg", () => {
    const cases: [Fields, Partial<typeof MAG1_DESIGN>][] = [
      [{ exitSwitchInput: "other_input" }, { RexWrongInput: true }],
      [{ pushButtonCuts: "controller_input" }, { ButtonBypassed: true }],
      [{ fireRelayCuts: "main_supply_only" }, { FireWrongSide: true }],
      [{ sensorRelayMode: "fail_secure" }, { RexFailSafe: false }],
    ];
    for (const [detailing, flipped] of cases) {
      const m = model({ detailing });
      const check = withPackSet(set, () => checkDoor(m.elements, m.elements["D-1"]!));
      expect(check.s === "checked" && check.verdict.constants).toEqual({ ...MAG1_DESIGN, ...flipped });
    }
  });

  it("flipping the button's wiring on the saved detailing turns the door red, and flipping it back clears it", () => {
    const clean = model();
    const red = apply(set, clean, [saveDetailing("HW-1", { ...DESIGN_DETAILING, pushButtonCuts: "controller_input" }, "HW-1")]);
    const back = apply(set, red, [saveDetailing("HW-1", { ...DESIGN_DETAILING, pushButtonCuts: "lock_power" }, "HW-1")]);
    expect([ours(clean).length, ours(red).map((f) => f.rule), ours(back).length]).toEqual([0, [E], 0]);
  });
});

describe("the other openings refuse MAG-1's wiring, so a field is never silently ignored", () => {
  it.each([
    ["STR-1", { set: { electrifiedLock: "fail_secure", egressSide: "free" }, detailing: { exitSwitchInput: "lock_power" } }, "STR-1 models the inside switch on a controller input, not in the lock's power"],
    ["MOR-1", { set: { electrifiedLock: "fail_secure", egressSide: "free" }, detailing: { exitSwitchInput: "lock_power" } }, "MOR-1 models the inside switch on a controller input, not in the lock's power"],
    ["CLS-1", { set: { electrifiedLock: "fail_secure", egressSide: "free" }, detailing: { exitSwitchInput: "lock_power" } }, "CLS-1 models the inside switch on a controller input, not in the lock's power"],
    ["STA-1", { set: { egressSide: "free" }, detailing: { exitSwitchInput: "exit_request_input", fireRelayCuts: "main_supply_only" } }, "STA-1 models one final DC bus, so its fire relay can't cut the main supply only"],
    ["STR-1", { set: { electrifiedLock: "fail_secure", egressSide: "free" }, detailing: { exitSwitchInput: "exit_request_input", pushButtonCuts: "lock_power" } }, "the detailing's pushButtonCuts doesn't apply to STR-1"],
    ["MOR-1", { set: { electrifiedLock: "fail_secure", egressSide: "free" }, detailing: { exitSwitchInput: "exit_request_input", sensorRelayMode: "fail_safe" } }, "the detailing's sensorRelayMode doesn't apply to MOR-1"],
    ["CLS-1", { set: { electrifiedLock: "fail_secure", egressSide: "free" }, detailing: { exitSwitchInput: "other_input", sensorHoldTicks: 2 } }, "the detailing's sensorHoldTicks doesn't apply to CLS-1"],
    ["STA-1", { set: { egressSide: "free" }, detailing: { exitSwitchInput: "exit_request_input", pushButtonHoldTicks: 60 } }, "the detailing's pushButtonHoldTicks doesn't apply to STA-1"],
  ] as const)("%s refuses %j", (opening, build, reason) => {
    expect(findings(model({ ...(build as Build), opening }))).toEqual(notChecked(reason));
  });

  it("the record refuses a sensor hold past 4 ticks, a button hold past 60, and values outside the new lists", () => {
    const m = model();
    for (const bad of [{ sensorHoldTicks: 5 }, { pushButtonHoldTicks: 61 }, { pushButtonHoldTicks: 0 }, { pushButtonCuts: "both" }, { sensorRelayMode: "maybe" }, { exitSwitchInput: "lock_relay" }]) {
      expect([bad, refusal(set, m, saveDetailing("HW-2", { ...DESIGN_DETAILING, ...bad }))]).not.toEqual([bad, null]);
    }
    expect(refusal(set, m, saveDetailing("HW-2", { ...DESIGN_DETAILING, sensorHoldTicks: 4, pushButtonHoldTicks: 1 }))).toBeNull();
  });
});

describe("Openings' egress_held_fail_safe warning on an exit door detailed as MAG-1: Openings' rule unchanged, MAG-1's answer beside it", () => {
  // An exit door: Openings reads a supplied occupant load as the marker.
  const exitDoor = { "openings.occupant_load": 40 };
  const rules = (m: ModelState) => runPackLint(m, set).map((f) => f.rule).filter((r) => r === HELD_FAIL_SAFE || OURS.has(r));

  it("as designed, Openings still warns (it doesn't model release paths) and the detailer stays silent: the release paths hold in every state", () => {
    expect(rules(model({ values: exitDoor }))).toEqual([HELD_FAIL_SAFE]);
  });

  it("with the exit button only a controller input, Openings warns and the detailer confirms it as an error", () => {
    expect(rules(model({ values: exitDoor, detailing: { pushButtonCuts: "controller_input" } })).sort()).toEqual([E, HELD_FAIL_SAFE].sort());
  });
});
