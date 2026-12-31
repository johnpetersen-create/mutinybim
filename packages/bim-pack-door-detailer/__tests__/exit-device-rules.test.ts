/**
 * @jest-environment node
 *
 * ELR-2 through the rules, on a made-up door: D-1 in a made-up wall, hardware set HW-1 (Openings: panic hardware with a
 * fail-secure electrified lock, its latch retraction) and its detailing (this add-on). The design wiring stays clean;
 * each fault a field can reach is named with its shortest steps, and its constants and witness length are its TLC
 * case's; a set or detailing ELR-2 can't be read as is a model_not_checked warning with its reason.
 * Synthetic generic openings only; nothing here describes a real door, product or place.
 */
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { checkDoor, ELR2_DESIGN, RULE_IDS } from "../src";
import { loadCases, openingDir } from "./helpers/formal";
import { apply, detailerSet, door, emptyModel, level, refusal, saveDetailing, saveSet, setValues, wall } from "./helpers/model";

const set = detailerSet();
const OURS = new Set<string>(Object.values(RULE_IDS));
const E = RULE_IDS.egressModel;
const N = RULE_IDS.modelNotChecked;

type Fields = Record<string, unknown>;
interface Build {
  readonly set?: Fields;
  readonly detailing?: Fields;
  readonly values?: Fields;
}

/** ELR-2 as designed: the device's own switch on a monitoring input, and no outside plate. */
const DESIGN_DETAILING: Fields = { opening: "ELR-2", exitSwitchInput: "other_input", outsidePlate: "none" };

function model({ set: s = {}, detailing = {}, values = {} }: Build = {}): ModelState {
  return apply(set, emptyModel("door-detailer-elr2"), [
    level,
    wall("W-1", 0),
    door("D-1", "W-1", values),
    saveSet("HW-1", { latching: "panic_hardware", ...s } as Record<string, string | undefined>),
    saveDetailing("HW-1", { ...DESIGN_DETAILING, ...detailing }),
    setValues(["D-1"], { "openings.hardware_set": "HW-1" }),
  ]);
}

const ours = (m: ModelState) => runPackLint(m, set).filter((f) => OURS.has(f.rule));
const notChecked = (reason: string) => [[N, "warning", `D-1: modelled opening not checked: ${reason} (set HW-1).`]];
const verdictOf = (m: ModelState) => {
  const c = withPackSet(set, () => checkDoor(m.elements, m.elements["D-1"]!));
  if (c.s !== "checked") throw new Error(`expected a checked door, got ${JSON.stringify(c)}`);
  return c.verdict;
};
const tlcCase = (short: string) => loadCases(openingDir("ELR-2")).find((c) => c.short === short)!;

describe("ELR-2 through the rules", () => {
  it("the design wiring stays clean, with its defaults left out or written in, on panic or fire exit hardware", () => {
    expect(ours(model())).toEqual([]);
    expect(ours(model({ set: { latching: "fire_exit_hardware" } }))).toEqual([]);
    const explicit: Fields = { powerTransfer: "ept", fireRelayCuts: "lock_power", mechanicalDogging: "none", retractionTicks: 2, strikeTimeTicks: 8, entryWindowTicks: 4, exitUnlockTicks: 8 };
    expect(ours(model({ detailing: explicit }))).toEqual([]);
  });

  it("the rules explore design.cfg's constants", () => {
    const v = verdictOf(model());
    expect([v.opening, v.constants, v.distinct, v.violations]).toEqual(["ELR-2", ELR2_DESIGN, 158, []]);
  });

  it.each([
    ["the fire relay on a controller input", { detailing: { fireRelayCuts: "controller_input" } }, "D-1: ELR-2 model fails FireRelatches (latch stays retracted in a fire alarm) in 4 steps: card, fire alarm, 0.5 s, 0.5 s; set HW-1."],
    ["key dogging", { detailing: { mechanicalDogging: "key_dogging" } }, "D-1: ELR-2 model fails SecureAtRest (latch retracted at rest) in 1 step: dogged by key; set HW-1 (+2 more)."],
    ["an outside plate on the exit-request input", { detailing: { outsidePlate: "exit_request_input" } }, "D-1: ELR-2 model fails NoUnauthorizedRetraction (latch retracted without a card) in 4 steps: outside plate, controller retracts latch, 0.5 s, 0.5 s; set HW-1."],
    ["a 0.5 s card grant", { detailing: { strikeTimeTicks: 1 } }, "D-1: ELR-2 model fails RequestServedByBound (a card doesn't retract the latch in time) in 5 steps: card, 0.5 s, 0.5 s, 0.5 s, 0.5 s; set HW-1."],
    ["a card grant no longer than the stroke", { detailing: { strikeTimeTicks: 2 } }, "D-1: ELR-2 model fails RequestServedByBound (a card doesn't retract the latch in time) in 5 steps: card, 0.5 s, 0.5 s, 0.5 s, 0.5 s; set HW-1."],
    ["an added lock that takes several operations", { set: { mechanicalLock: "several_operations" } }, "D-1: ELR-2 model fails FreeEgress (the push bar alone doesn't open the door from inside) in its starting state; set HW-1."],
  ] as const)("%s: one egress_model error with its shortest steps", (_, build, message) => {
    expect(ours(model(build)).map((f) => [f.rule, f.severity, f.elementIds, f.message])).toEqual([[E, "error", ["D-1"], message]]);
  });

  it.each([
    [{ fireRelayCuts: "controller_input" }, "fire-bypass"],
    [{ mechanicalDogging: "key_dogging" }, "mechanically-dogged"],
    [{ outsidePlate: "exit_request_input" }, "outside-wired-to-rex"],
    [{ strikeTimeTicks: 1 }, "retraction-exceeds-grant"],
  ] as const)("%j gives the constants of TLC's %s, and breaks its property in as many states", (detailing, short) => {
    const v = verdictOf(model({ detailing }));
    const c = tlcCase(short);
    expect(v.constants).toEqual(c.cfg.constants);
    expect(v.violations.find((k) => k.property === c.expected.name)?.trace.length).toBe(c.expected.witnessStates);
  });

  it("key dogging also holds the latch back in a fire alarm and with power off; those are the +2", () => {
    expect(verdictOf(model({ detailing: { mechanicalDogging: "key_dogging" } })).violations.map((v) => [v.property, v.trace.map((s) => s.action)])).toEqual([
      ["SecureAtRest", [null, "Dog"]],
      ["FireRelatches", [null, "Dog", "FireOn"]],
      ["PowerLossRelatches", [null, "Dog", "PowerLoss"]],
    ]);
  });

  it("an added lock is ExtraDeadbolt alone, which no committed case covers", () => {
    expect(verdictOf(model({ set: { mechanicalLock: "several_operations" } })).constants).toEqual({ ...ELR2_DESIGN, ExtraDeadbolt: true });
    expect(loadCases(openingDir("ELR-2")).some((c) => c.cfg.constants.ExtraDeadbolt)).toBe(false);
  });

  it("the grant must outlast the stroke: 3 ticks serve the 2-tick stroke; the longest stroke needs 5", () => {
    expect(ours(model({ detailing: { strikeTimeTicks: 3 } }))).toEqual([]);
    expect(ours(model({ detailing: { retractionTicks: 4 } }))).toEqual([]);
    expect(ours(model({ detailing: { retractionTicks: 4, strikeTimeTicks: 5 } }))).toEqual([]);
    expect(ours(model({ detailing: { retractionTicks: 4, strikeTimeTicks: 4 } })).map((f) => f.rule)).toEqual([E]);
  });
});

describe("a set or detailing ELR-2 doesn't model is a warning that names why, never a silent pass", () => {
  it.each([
    ["no electrified lock", { set: { electrifiedLock: "none", egressSide: undefined } }, "the set has no electrified lock for the exit device's latch retraction"],
    ["a fail-safe lock", { set: { electrifiedLock: "fail_safe" } }, "ELR-2 models latch retraction that relatches with power off (fail-secure); the set's lock is fail-safe"],
    ["a latch that isn't an exit device", { set: { latching: "positive_latch" } }, "ELR-2 models an exit device; the set's latching isn't panic or fire exit hardware"],
    ["a held egress side", { set: { egressSide: "held_when_locked" } }, "ELR-2's push bar always retracts the latch; the set says its egress side is held"],
    ["a powered operator", { set: { closingDevice: "operator" } }, "a powered operator isn't part of ELR-2"],
    ["a separate one-operation lock", { set: { mechanicalLock: "one_operation" } }, "ELR-2 doesn't model the set's separate mechanical lock"],
    ["a separately released bolt", { set: { egressRestraints: [{ label: "bolt", release: "separate" }] } }, `ELR-2 doesn't model the set's separately released restraint "bolt"`],
    ["the switch on the exit-request input", { detailing: { exitSwitchInput: "exit_request_input" } }, "ELR-2 models the exit device's own switch on a monitoring input only"],
    ["the switch in lock power", { detailing: { exitSwitchInput: "lock_power" } }, "ELR-2 models the inside switch on a controller input, not in the lock's power"],
    ["no power transfer", { detailing: { powerTransfer: "none" } }, "an exit device in the leaf needs a power transfer, and the detailing has none"],
    ["a fire relay on the main supply only", { detailing: { fireRelayCuts: "main_supply_only" } }, "ELR-2 models one supply, so its fire relay can't cut the main supply only"],
    ["one of the mag lock's fields", { detailing: { pushButtonCuts: "lock_power" } }, "the detailing's pushButtonCuts doesn't apply to ELR-2"],
    ["a pair", { values: { "architecture.door_operation": "DOUBLE_DOOR_DOUBLE_SWING" } }, "the door is a pair; ELR-2 models one leaf"],
  ] as const)("%s", (_, build, reason) => {
    expect(ours(model(build)).map((f) => [f.rule, f.severity, f.message])).toEqual(notChecked(reason));
  });

  it.each([
    ["STR-1", { mechanicalDogging: "none" }, "mechanicalDogging"],
    ["MOR-1", { retractionTicks: 2 }, "retractionTicks"],
  ] as const)("%s refuses ELR-2's own field %j", (opening, field, name) => {
    const m = model({ set: { latching: "positive_latch" }, detailing: { opening, exitSwitchInput: "exit_request_input", ...field } });
    expect(ours(m).map((f) => [f.rule, f.severity, f.message])).toEqual(notChecked(`the detailing's ${name} doesn't apply to ${opening}`));
  });

  it("the record refuses a stroke outside 1 to 4 ticks and an unknown dogging", () => {
    const m = model();
    for (const bad of [{ retractionTicks: 0 }, { retractionTicks: 5 }, { mechanicalDogging: "sometimes" }]) {
      expect([bad, refusal(set, m, saveDetailing("HW-2", { ...DESIGN_DETAILING, ...bad }))]).not.toEqual([bad, null]);
    }
    expect(refusal(set, m, saveDetailing("HW-2", { ...DESIGN_DETAILING, retractionTicks: 4, mechanicalDogging: "key_dogging" }))).toBeNull();
  });
});
