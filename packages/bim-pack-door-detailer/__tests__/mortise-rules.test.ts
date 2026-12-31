/**
 * @jest-environment node
 *
 * MOR-1, STA-1 and CLS-1 through the rules, on made-up doors: one door D-1 in a made-up wall, hardware set HW-1
 * (Openings) and its detailing (this add-on). Per opening, the design wiring stays clean, each fault a field can reach
 * is named with its shortest steps by the rule that owns it, and a set or detailing the opening can't be read as is a
 * model_not_checked warning with its reason. Synthetic generic openings only; nothing here describes a real door,
 * product or place.
 */
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { checkDoor, MODEL_IDS, OPENING_MODELS, PROPERTY_MEANINGS, RULE_IDS, STEP_WORDS, stepWords, type ModelId } from "../src";
import { apply, detailerSet, door, emptyModel, level, refusal, saveDetailing, saveSet, setValues, wall } from "./helpers/model";

const set = detailerSet();
const OURS = new Set<string>(Object.values(RULE_IDS));
const E = RULE_IDS.egressModel;
const F = RULE_IDS.fireReentry;
const N = RULE_IDS.modelNotChecked;
const A = RULE_IDS.forcedDoorAlarm;

type Fields = Record<string, unknown>;
interface Build {
  readonly set?: Record<string, string | undefined>;
  readonly detailing?: Fields;
  readonly values?: Record<string, unknown>;
}

/** Each opening's design wiring: the Openings set and the detailing that make design.cfg's constants. */
const DESIGN: Readonly<Record<Exclude<ModelId, "STR-1" | "MAG-1" | "ELR-2">, { readonly set: Record<string, string>; readonly detailing: Fields }>> = {
  // EU mortise (fail-secure), inside lever free, RX on the exit-request input, through an EPT.
  "MOR-1": { set: {}, detailing: { opening: "MOR-1" } },
  // EL mortise (fail-safe) on a stair door; the fire relay cuts the lock's final feed.
  "STA-1": { set: { electrifiedLock: "fail_safe" }, detailing: { opening: "STA-1" } },
  // EU mortise with lockdown; the inside switch lands on a monitor-only input, so it can't unlock during lockdown.
  "CLS-1": { set: {}, detailing: { opening: "CLS-1", exitSwitchInput: "other_input" } },
};

function model(id: keyof typeof DESIGN, { set: s = {}, detailing = {}, values = {} }: Build = {}): ModelState {
  return apply(set, emptyModel(`door-detailer-${id}`), [
    level,
    wall("W-1", 0),
    door("D-1", "W-1", values),
    saveSet("HW-1", { ...DESIGN[id].set, ...s }),
    saveDetailing("HW-1", { ...DESIGN[id].detailing, ...detailing }),
    setValues(["D-1"], { "openings.hardware_set": "HW-1" }),
  ]);
}

const ours = (m: ModelState) => runPackLint(m, set).filter((f) => OURS.has(f.rule));
const findings = (m: ModelState) => ours(m).map((f) => [f.rule, f.message]);

describe.each(Object.keys(DESIGN) as (keyof typeof DESIGN)[])("%s through the rules", (id) => {
  it("the design wiring stays clean, with its defaults left out or written in, and at unequal timers", () => {
    expect(ours(model(id))).toEqual([]);
    const explicit: Fields = { powerTransfer: "ept", strikeTimeTicks: 8, entryWindowTicks: 3, exitUnlockTicks: 6 };
    if (id === "STA-1") explicit.fireRelayCuts = "lock_power";
    if (id === "CLS-1") Object.assign(explicit, { cardDuringLockdown: "refused", lockdownAfterRestart: "kept" });
    expect(ours(model(id, { detailing: explicit }))).toEqual([]);
  });

  it("the rules explore the opening's design constants with the power transfer intact", () => {
    const m = model(id);
    const check = withPackSet(set, () => checkDoor(m.elements, m.elements["D-1"]!));
    expect(check.s === "checked" && [check.verdict.opening, check.verdict.constants, check.verdict.violations]).toEqual([id, OPENING_MODELS[id].design, []]);
  });

  it("a pair is not checked: the opening models one leaf", () => {
    expect(findings(model(id, { values: { "architecture.door_operation": "DOUBLE_DOOR_DOUBLE_SWING" } }))).toEqual([[N, `D-1: modelled opening not checked: the door is a pair; ${id} models one leaf (set HW-1).`]]);
  });

  it.each([
    ["no electrified lock", { set: { electrifiedLock: "none", egressSide: undefined } }, "the set has no electrified lock for the mortise"],
    ["no latch", { set: { latching: "none" } }, "the set has no latch for the mortise to hold"],
    ["a powered operator", { set: { closingDevice: "operator" } }, `a powered operator isn't part of ${id}`],
    ["a lock needing a key", { set: { mechanicalLock: "key_tool_or_knowledge" } }, `${id} assumes a free inside lever; the set's lock isn't`],
    ["a separately released bolt", { set: { egressRestraints: [{ label: "bolt", release: "separate" }] } }, `${id} doesn't model the set's separately released restraint "bolt"`],
    ["an outside plate", { detailing: { outsidePlate: "exit_request_input" } }, `${id} has no outside plate`],
    ["no power transfer", { detailing: { powerTransfer: "none" } }, "a mortise in the leaf needs a power transfer, and the detailing has none"],
  ] as const)("%s: a warning that names why, never a silent pass", (_, build, reason) => {
    expect(findings(model(id, build as Build))).toEqual([[N, `D-1: modelled opening not checked: ${reason} (set HW-1).`]]);
  });
});

describe("each fault a field can reach is named by the rule that owns it, with its shortest steps", () => {
  it.each([
    ["MOR-1", "wrong-rex-input", { detailing: { exitSwitchInput: "other_input" } }, [[A, "D-1: MOR-1 model fails NoFalseForcedDoorAlarm (forced-door alarm on a normal exit) in 1 step: inside exit; set HW-1."]]],
    ["MOR-1", "both-levers-controlled", { set: { egressSide: "held_when_locked" } }, [[E, "D-1: MOR-1 model fails FreeEgress (no free exit from inside) in its starting state; set HW-1 (+1 more)."]]],
    ["STA-1", "fire-wrong-side", { detailing: { fireRelayCuts: "controller_input" } }, [[F, "D-1: STA-1 model fails FireReentry (stair side stays locked in a fire alarm) in 1 step: fire alarm; set HW-1."]]],
    [
      "STA-1",
      "wrong-eu-mode",
      { set: { electrifiedLock: "fail_secure" } },
      [
        [E, "D-1: STA-1 model fails SecureAtRest (stair side unlocked at rest) in its starting state; set HW-1."],
        [F, "D-1: STA-1 model fails FireReentry (stair side stays locked in a fire alarm) in 1 step: fire alarm; set HW-1 (+1 more)."],
      ],
    ],
    ["STA-1", "both-levers-controlled", { set: { egressSide: "held_when_locked" } }, [[E, "D-1: STA-1 model fails FreeEgress (no free exit from inside) in its starting state; set HW-1."]]],
    [
      "CLS-1",
      "rex-unlocks",
      { detailing: { exitSwitchInput: "exit_request_input" } },
      [[E, "D-1: CLS-1 model fails LockdownBlocksElectricalEntry (outside lever unlocked in lockdown) in 3 steps: lockdown, inside exit, controller unlocks; set HW-1."]],
    ],
    ["CLS-1", "card-bypasses-lockdown", { detailing: { cardDuringLockdown: "granted" } }, [[E, "D-1: CLS-1 model fails LockdownBlocksElectricalEntry (outside lever unlocked in lockdown) in 2 steps: lockdown, card; set HW-1."]]],
    ["CLS-1", "restart-clears-lockdown", { detailing: { lockdownAfterRestart: "cleared" } }, [[E, "D-1: CLS-1 model fails LockCommandRetained (lockdown lost before an authorised reset) in 3 steps: lockdown, power off, power back; set HW-1."]]],
    ["CLS-1", "both-levers-controlled", { set: { egressSide: "held_when_locked" } }, [[E, "D-1: CLS-1 model fails FreeEgress (no free exit from inside) in its starting state; set HW-1 (+1 more)."]]],
  ] as const)("%s %s", (id, _, build, expected) => {
    const out = ours(model(id, build as Build));
    expect(out.map((f) => [f.rule, f.message])).toEqual(expected);
    // The forced-door alarm is a nuisance alarm: a warning (#338). Every other model finding is an error.
    expect(out.every((f) => f.severity === (f.rule === A ? "warning" : "error") && f.elementIds.join() === "D-1")).toBe(true);
  });

  it("flipping one wiring field on the saved detailing turns the door red, and flipping it back clears it", () => {
    const clean = model("CLS-1");
    const red = apply(set, clean, [saveDetailing("HW-1", { ...DESIGN["CLS-1"].detailing, cardDuringLockdown: "granted" }, "HW-1")]);
    const back = apply(set, red, [saveDetailing("HW-1", { ...DESIGN["CLS-1"].detailing, cardDuringLockdown: "refused" }, "HW-1")]);
    expect([ours(clean).length, ours(red).map((f) => f.rule), ours(back).length]).toEqual([0, [E], 0]);
  });

  it("model_not_checked never speaks beside a model finding, and each rule speaks at most once for a door", () => {
    const builds: [keyof typeof DESIGN, Build][] = [
      ["STA-1", { set: { electrifiedLock: "fail_secure", egressSide: "held_when_locked" }, detailing: { fireRelayCuts: "controller_input" } }],
      ["STA-1", { set: { electrifiedLock: "fail_secure" }, detailing: { exitSwitchInput: "other_input" } }],
      ["CLS-1", { set: { egressSide: "held_when_locked" }, detailing: { cardDuringLockdown: "granted", lockdownAfterRestart: "cleared" } }],
      ["MOR-1", { set: { egressSide: "held_when_locked" }, detailing: { exitSwitchInput: "other_input", powerTransfer: "none" } }],
    ];
    for (const [id, build] of builds) {
      const rules = ours(model(id, build)).map((f) => f.rule);
      expect(new Set(rules).size).toBe(rules.length);
      expect(rules.includes(N) && rules.length > 1).toBe(false);
    }
  });
});

describe("what each opening reads, and nothing else", () => {
  it.each([
    ["MOR-1", { set: { electrifiedLock: "fail_safe" } }, "MOR-1 models an EU (fail-secure) mortise; the set's lock is fail-safe"],
    ["CLS-1", { set: { electrifiedLock: "fail_safe" } }, "CLS-1 models an EU (fail-secure) mortise; the set's lock is fail-safe"],
    ["STA-1", { detailing: { exitSwitchInput: "other_input" } }, "STA-1 models the inside switch on the exit-request input only"],
    ["MOR-1", { detailing: { fireRelayCuts: "lock_power" } }, "the detailing's fireRelayCuts doesn't apply to MOR-1"],
    ["MOR-1", { detailing: { lockdownAfterRestart: "kept" } }, "the detailing's lockdownAfterRestart doesn't apply to MOR-1"],
    ["STA-1", { detailing: { cardDuringLockdown: "refused" } }, "the detailing's cardDuringLockdown doesn't apply to STA-1"],
    ["CLS-1", { detailing: { fireRelayCuts: "controller_input" } }, "the detailing's fireRelayCuts doesn't apply to CLS-1"],
  ] as const)("%s refuses %j: %s", (id, build, reason) => {
    expect(findings(model(id, build as Build))).toEqual([[N, `D-1: modelled opening not checked: ${reason} (set HW-1).`]]);
  });

  it("STR-1 refuses the mortise fields too, so a field is never silently ignored", () => {
    const m = apply(set, emptyModel("door-detailer-str1-field"), [
      level,
      wall("W-1", 0),
      door("D-1", "W-1", {}),
      saveSet("HW-1", {}),
      saveDetailing("HW-1", { powerTransfer: "ept" }),
      setValues(["D-1"], { "openings.hardware_set": "HW-1" }),
    ]);
    expect(findings(m)).toEqual([[N, "D-1: modelled opening not checked: the detailing's powerTransfer doesn't apply to STR-1 (set HW-1)."]]);
  });

  it("the record refuses values outside each new field's list", () => {
    const m = model("MOR-1");
    for (const bad of [{ powerTransfer: "wire_loop" }, { fireRelayCuts: "both" }, { cardDuringLockdown: "sometimes" }, { lockdownAfterRestart: "maybe" }, { opening: "MOR-2" }]) {
      expect(refusal(set, m, saveDetailing("HW-2", { ...DESIGN["MOR-1"].detailing, ...bad }))).not.toBeNull();
    }
    expect(refusal(set, m, saveDetailing("HW-2", { opening: "CLS-1", exitSwitchInput: "other_input", lockdownAfterRestart: "kept" }))).toBeNull();
  });
});

describe("the words a finding prints", () => {
  it.each([...MODEL_IDS])("%s: every design check has a meaning, and no meaning is for a check the opening lacks", (id) => {
    const m = OPENING_MODELS[id];
    expect(Object.keys(PROPERTY_MEANINGS[id]).sort()).toEqual([...m.designInvariants, ...m.designProperties].sort());
  });

  it.each([...MODEL_IDS])("%s: every action has step words", (id) => {
    const m = OPENING_MODELS[id];
    for (const a of m.spec(m.design).actions) expect([a.name, a.name in STEP_WORDS]).toEqual([a.name, true]);
  });

  it("an exit the controller honours reads as the hardware it moves", () => {
    expect(["STR-1", "MOR-1", "STA-1", "CLS-1"].map((id) => stepWords("HonourExit", id as ModelId))).toEqual([
      "controller releases strike",
      "controller unlocks",
      "controller unlocks stair side",
      "controller unlocks",
    ]);
  });
});
