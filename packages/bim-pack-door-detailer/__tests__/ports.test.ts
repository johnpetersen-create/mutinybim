/**
 * @jest-environment node
 *
 * The step 2 to step 4 ports (MOR-1, STA-1, CLS-1, MAG-1, ELR-2) on single steps the whole-graph tests can't name: what one
 * action does to the whole state, the ASSUMEs TLC enforces, MOR-1's supporting positive (an open power transfer loses
 * electrical entry while mechanical egress survives), MAG-1's release paths and its repeated successors, and ELR-2's
 * retraction stroke.
 * Synthetic generic openings only.
 */
import { canonicalFromExploration, CLS1_DESIGN, cls1Spec, ELR2_DESIGN, elr2Spec, explore, MAG1_DESIGN, mag1Spec, MOR1_DESIGN, mor1Spec, MODEL_IDS, OPENING_MODELS, STA1_DESIGN, sta1Spec, type Mag1State, type Spec, type State } from "../src";

const run = <S extends State>(spec: Spec<S>, names: readonly string[]): S => {
  let s = spec.init[0]!;
  for (const name of names) {
    const next = spec.actions.find((a) => a.name === name)!.next(s);
    // MAG-1's Card and Motion give one identical copy per live supply (TLC's disjunct branches): still one state.
    if (next.length === 0) throw new Error(`${name} is not enabled`);
    if (next.some((n) => JSON.stringify(n) !== JSON.stringify(next[0]))) throw new Error(`${name} has more than one successor`);
    s = next[0]!;
  }
  return s;
};
const isEnabled = <S extends State>(spec: Spec<S>, s: S, name: string) => spec.actions.find((a) => a.name === name)!.next(s).length > 0;
const holds = <S extends State>(spec: Spec<S>, s: S, name: string) => spec.invariants.find((i) => i.name === name)!.holds(s);

describe("ASSUME: positive whole-number timers and Boolean switches, for every opening", () => {
  it.each(MODEL_IDS.flatMap((id) => OPENING_MODELS[id].switches.map((k) => [id, k] as const)))("%s refuses a non-Boolean %s, as TLC refuses it at ASSUME", (id, k) => {
    const m = OPENING_MODELS[id];
    for (const bad of [1, "TRUE", null]) expect(() => m.spec({ ...m.design, [k]: bad } as never)).toThrow(`${id} ASSUME fails: ${k} must be Boolean`);
  });

  it.each(MODEL_IDS.flatMap((id) => Object.keys(OPENING_MODELS[id].timerLimits).map((k) => [id, k] as const)))("%s refuses a %s of 0 or 1.5 ticks", (id, k) => {
    const m = OPENING_MODELS[id];
    for (const bad of [0, 1.5]) expect(() => m.spec({ ...m.design, [k]: bad })).toThrow(`${id} ASSUME fails: ${k} must be a whole number of ticks above 0`);
  });

  it("each opening's timer limits name exactly its timer constants (every design constant that isn't a switch)", () => {
    for (const id of MODEL_IDS) {
      const m = OPENING_MODELS[id];
      expect([id, Object.keys(m.timerLimits).sort()]).toEqual([id, Object.keys(m.design).filter((k) => !m.switches.includes(k)).sort()]);
    }
  });
});

// Regression for the P9 review's F1 mutant: FireOn and FireOff named the other way round kept every count green, so
// only TLC's graph caught it. This catches it in one step, without the graph.
describe("the fire event names keep their transitions, for every opening", () => {
  // MAG-1's fire relay latches: FireOn also trips the latch, FireOff leaves it, and only FireReset clears it.
  const LATCHED: Readonly<Partial<Record<string, Readonly<Record<string, boolean>>>>> = { "MAG-1": { fireLatch: true } };
  it.each([...MODEL_IDS])("%s: FireOn sets only the alarm (and a latch), and FireOff puts the state back (but a latch)", (id) => {
    const model = OPENING_MODELS[id];
    const spec = model.spec(model.design);
    const initial = spec.init[0]!;
    const latch = LATCHED[id] ?? {};
    expect(run(spec, ["FireOn"])).toEqual({ ...initial, fire: true, ...latch });
    expect(run(spec, ["FireOn", "FireOff"])).toEqual({ ...initial, ...latch });
  });

  it("MAG-1: FireReset clears the latch only once the alarm has cleared", () => {
    const spec = mag1Spec(MAG1_DESIGN);
    expect(isEnabled(spec, run(spec, ["FireOn"]), "FireReset")).toBe(false);
    expect(run(spec, ["FireOn", "FireOff", "FireReset"])).toEqual(spec.init[0]);
  });
});

describe("MOR-1: EU mortise through an EPT", () => {
  it("an inside exit with the RX on the exit-request input asks the controller and raises no alarm; HonourExit then unlocks the outside lever", () => {
    const spec = mor1Spec(MOR1_DESIGN);
    const opened = run(spec, ["InsideOpen"]);
    expect(opened).toEqual({ ...spec.init[0]!, lever: "inside", doorOpen: true, exitReq: "inside" });
    const honoured = run(spec, ["InsideOpen", "HonourExit"]);
    expect([honoured.strikeLeft, honoured.cause, holds(spec, honoured, "EntryCommandDelivered")]).toEqual([4, "inside", true]);
  });

  it("with the RX on another input, the same exit sends no request and raises the forced-door alarm", () => {
    const spec = mor1Spec({ ...MOR1_DESIGN, WrongRexInput: true }, { invariants: ["NoFalseForcedDoorAlarm"], properties: [] });
    const opened = run(spec, ["InsideOpen"]);
    expect([opened.exitReq, opened.forcedAlarm, holds(spec, opened, "NoFalseForcedDoorAlarm")]).toEqual(["none", true, false]);
  });

  it("an open EPT conductor while a card holds the relay leaves the outside lever locked: the shortest break of EntryCommandDelivered is card, then the break", () => {
    const x = explore(mor1Spec({ ...MOR1_DESIGN, AllowEPTBreak: true }, { invariants: ["EntryCommandDelivered"], properties: [] }), { stopAtFirstViolation: true });
    expect(x.violations.map((v) => [v.property, v.trace.map((t) => t.action)])).toEqual([["EntryCommandDelivered", [null, "Card", "EPTBreak"]]]);
  });

  it("supporting positive: with the EPT free to open, every reachable state still has free egress, fire egress and a locked outside lever on power loss", () => {
    const spec = mor1Spec({ ...MOR1_DESIGN, AllowEPTBreak: true }, { invariants: ["FreeEgress", "FireEgress", "FailSecureOnPowerLoss"], properties: [] });
    const x = explore(spec);
    expect([x.complete, x.violations, x.distinct]).toEqual([true, [], 376]);
    // The break is really reachable, and the inside lever opens through it.
    const broken = x.states.filter((s) => s.broken && !s.doorOpen);
    expect(broken.length).toBeGreaterThan(0);
    expect(broken.every((s) => isEnabled(spec, s, "InsideOpen"))).toBe(true);
  });
});

describe("STA-1: EL stair door with fire re-entry", () => {
  it("at rest the stair side is locked; a fire alarm cuts the lock's final feed and unlocks it", () => {
    const spec = sta1Spec(STA1_DESIGN);
    const init = spec.init[0]!;
    expect(isEnabled(spec, init, "StairSideOpen")).toBe(false);
    const fire = run(spec, ["FireOn"]);
    expect([isEnabled(spec, fire, "StairSideOpen"), holds(spec, fire, "FireReentry"), holds(spec, fire, "NoFireLatchRetraction")]).toEqual([true, true, true]);
  });

  it("loss of power unlocks the stair side too (fail-safe)", () => {
    const spec = sta1Spec(STA1_DESIGN);
    expect(isEnabled(spec, run(spec, ["PowerLoss"]), "StairSideOpen")).toBe(true);
  });

  it("with the fire relay on the wrong side, the feed stays live in a fire alarm and the stair side stays locked", () => {
    const spec = sta1Spec({ ...STA1_DESIGN, FireWrongSide: true });
    const fire = run(spec, ["FireOn"]);
    expect([isEnabled(spec, fire, "StairSideOpen"), holds(spec, fire, "FireReentry")]).toEqual([false, false]);
  });

  it("the inside lever is free in every state, so an inside exit is always possible from a closed door", () => {
    const spec = sta1Spec(STA1_DESIGN, { invariants: ["FreeEgress"], properties: [] });
    const x = explore(spec);
    expect([x.complete, x.violations]).toEqual([true, []]);
  });
});

describe("CLS-1: classroom lockdown", () => {
  it("lockdown cancels a running card grant (relays drop, the cause stays) and holds the outside lever locked", () => {
    const spec = cls1Spec(CLS1_DESIGN);
    const granted = run(spec, ["Card"]);
    expect(isEnabled(spec, granted, "OutsideOpen")).toBe(true);
    const locked = run(spec, ["Card", "InsideLock"]);
    expect(locked).toEqual({ ...granted, strikeLeft: 0, entryLeft: 0, exitReq: "none", cause: "card", lockdown: true, commandOutstanding: true });
    expect([isEnabled(spec, locked, "OutsideOpen"), isEnabled(spec, locked, "Card"), isEnabled(spec, locked, "InsideOpen")]).toEqual([false, false, true]);
  });

  it("only an authorised reset ends the lockdown; a power cycle keeps it", () => {
    const spec = cls1Spec(CLS1_DESIGN);
    const cycled = run(spec, ["InsideLock", "PowerLoss", "PowerReturn"]);
    expect([cycled.lockdown, cycled.commandOutstanding]).toEqual([true, true]);
    const reset = run(spec, ["InsideLock", "AuthReset"]);
    expect([reset.lockdown, reset.commandOutstanding, isEnabled(spec, reset, "Card")]).toEqual([false, false, true]);
  });

  it("an RX that only monitors records the exit but sends no request", () => {
    const spec = cls1Spec(CLS1_DESIGN);
    const opened = run(spec, ["InsideOpen"]);
    expect([opened.exitObserved, opened.exitReq]).toEqual([true, "none"]);
  });
});

describe("MAG-1: fail-safe mag lock with a PIR exit sensor, a timed exit button and a latching fire relay", () => {
  const design = mag1Spec(MAG1_DESIGN);
  const released = (s: Mag1State, spec: Spec<Mag1State> = design) => isEnabled(spec, s, "ManualOpen") || !s.doorClosed;

  it("at rest the lock holds; a detection, a press, a card, a fire alarm or loss of both supplies releases it", () => {
    const init = design.init[0]!;
    expect([released(init), holds(design, init, "SecureAtRest")]).toEqual([false, true]);
    for (const path of [["Motion"], ["PressExit"], ["Card"], ["FireOn"], ["MainLoss", "BatteryLoss"], ["SensorLoss"]]) {
      expect([path.join(","), released(run(design, path))]).toEqual([path.join(","), true]);
    }
    // Either supply alone keeps it locked.
    expect([released(run(design, ["MainLoss"])), released(run(design, ["BatteryLoss"]))]).toEqual([false, false]);
  });

  it("the button breaks lock power itself: from rest, ExitByButton opens the door with the button held and its timer running", () => {
    const opened = run(design, ["ExitByButton"]);
    expect(opened).toEqual({ ...design.init[0]!, buttonDown: true, buttonLeft: 60, doorClosed: false });
  });

  it("Card and Motion give one identical successor per live supply, as TLC does; every other action gives at most one", () => {
    const init = design.init[0]!;
    const next = (s: Mag1State, name: string) => design.actions.find((a) => a.name === name)!.next(s);
    expect([next(init, "Card").length, next(init, "Motion").length]).toEqual([2, 2]);
    expect(next(init, "Card")[0]).toEqual(next(init, "Card")[1]);
    const onBattery = run(design, ["MainLoss"]);
    expect([next(onBattery, "Card").length, next(onBattery, "Motion").length]).toEqual([1, 1]);
    const dark = run(design, ["MainLoss", "BatteryLoss"]);
    expect([next(dark, "Card").length, next(dark, "Motion").length]).toEqual([0, 0]);
    expect(next(run(design, ["SensorLoss"]), "Motion")).toEqual([]);
  });

  it("in a complete graph, only Card and Motion edges repeat, and each repeats exactly twice (both supplies on)", () => {
    const x = explore(mag1Spec({ ...MAG1_DESIGN, GrantTicks: 4, RexTicks: 3, PushTicks: 6 }, { invariants: [], properties: [] }));
    const { graph, repeated, occurrences } = canonicalFromExploration(x);
    const actions = new Set(repeated.map(([i]) => graph.actions[graph.edges[i]![1]]));
    expect([[...actions].sort(), [...new Set(repeated.map(([, n]) => n))], occurrences - graph.edges.length]).toEqual([["Card", "Motion"], [2], repeated.length]);
  });

  it("one motion: in every reachable closed state of the design, the lock is released or one detection releases it", () => {
    const spec = mag1Spec(MAG1_DESIGN, { invariants: [], properties: [] });
    const x = explore(spec);
    const motion = spec.actions.find((a) => a.name === "Motion")!;
    const stuck = x.states.filter((s) => s.doorClosed && !released(s, spec) && !motion.next(s).some((t) => released(t, spec)));
    expect([x.distinct, stuck.length]).toEqual([35_184, 0]);
  });

  it("with the sensor on an indication input a detection no longer releases, but the button still does (FreeEgress holds)", () => {
    const spec = mag1Spec({ ...MAG1_DESIGN, RexWrongInput: true }, { invariants: ["FreeEgress"], properties: [] });
    expect(released(run(spec, ["Motion"]), spec)).toBe(false);
    const x = explore(spec);
    expect([x.complete, x.violations]).toEqual([true, []]);
  });

  it("with the button bypassed, pressing it leaves the lock powered: FreeEgress fails in the starting state", () => {
    const spec = mag1Spec({ ...MAG1_DESIGN, ButtonBypassed: true });
    const init = spec.init[0]!;
    expect([isEnabled(spec, init, "ExitByButton"), released(run(spec, ["PressExit"]), spec), holds(spec, init, "FreeEgress")]).toEqual([false, false, false]);
  });

  it("with the fire relay before the standby join, a fire alarm leaves the battery feeding the lock", () => {
    const spec = mag1Spec({ ...MAG1_DESIGN, FireWrongSide: true });
    const fire = run(spec, ["FireOn"]);
    expect([released(fire, spec), holds(spec, fire, "FireRelease"), released(run(spec, ["BatteryLoss", "FireOn"]), spec)]).toEqual([false, false, true]);
  });

  it("the fire release holds until the relay is reset, not just until the alarm clears", () => {
    expect([released(run(design, ["FireOn", "FireOff"])), released(run(design, ["FireOn", "FireOff", "FireReset"]))]).toEqual([true, false]);
  });

  it("a sensor relay set fail-secure holds the lock when the sensor loses its own power", () => {
    const spec = mag1Spec({ ...MAG1_DESIGN, RexFailSafe: false });
    const lost = run(spec, ["SensorLoss"]);
    expect([released(lost, spec), holds(spec, lost, "SensorLossRelease"), released(run(design, ["SensorLoss"]))]).toEqual([false, false, true]);
  });
});

describe("ELR-2: electric latch retraction through an EPT", () => {
  const design = elr2Spec(ELR2_DESIGN);
  const ticks = (n: number) => Array.from({ length: n }, () => "Tick");

  it("a card starts the stroke at 0; it advances a step a tick up to RetractionTicks, then the latch is retracted until the grant ends", () => {
    expect([0, 1, 2, 3].map((n) => run(design, ["Card", ...ticks(n)]).age)).toEqual([0, 1, 2, 2]);
    // The grant is 8 ticks: with it over the coil drops and the latch springs back.
    const after = run(design, ["Card", ...ticks(8)]);
    expect([after.strikeLeft, after.age, after.awaiting]).toEqual([0, 0, false]);
  });

  it("losing power mid-stroke resets the stroke and drops the grant; a new card starts again from 0", () => {
    const lost = run(design, ["Card", "Tick", "PowerLoss"]);
    expect([lost.age, lost.strikeLeft, lost.awaiting]).toEqual([0, 0, false]);
    expect([0, 1].map((n) => run(design, ["Card", "Tick", "PowerLoss", "PowerReturn", "Card", ...ticks(n)]).age)).toEqual([0, 1]);
  });

  it("the schedule holds the latch back with no card, and a fire alarm cancels it for good", () => {
    const dogged = run(design, ["StartSchedule", ...ticks(5)]);
    expect([dogged.scheduled, dogged.age, holds(design, dogged, "NoUnauthorizedRetraction")]).toEqual([true, 2, true]);
    const cleared = run(design, ["StartSchedule", ...ticks(5), "FireOn", "FireOff"]);
    expect([cleared.scheduled, cleared.age]).toEqual([false, 0]);
  });

  it("the push bar works in every reachable state, an open power transfer included", () => {
    for (const broken of [false, true]) {
      const x = explore(elr2Spec({ ...ELR2_DESIGN, InitialEPTBroken: broken }, { invariants: ["FreeEgress"], properties: [] }));
      expect([broken, x.complete, x.violations]).toEqual([broken, true, []]);
    }
  });

  it("NewStrokeStartsAtZero rejects a coil that comes on with a stroke already under way", () => {
    const property = design.actionProperties.find((p) => p.name === "NewStrokeStartsAtZero")!;
    const card = run(design, ["Card"]);
    expect([property.holds(design.init[0]!, card), property.holds(design.init[0]!, { ...card, age: 1 })]).toEqual([true, false]);
  });
});
