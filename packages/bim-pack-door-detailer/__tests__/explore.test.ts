/**
 * @jest-environment node
 *
 * The explorer and the STR-1 port on small synthetic fixtures that the TLC graphs can't show:
 * - an action property that is actually broken (no STR-1 config breaks FireDoesNotUnlock, so without a negative
 *   fixture a removed check would go unnoticed);
 * - a state with no successor (STR-1 has none: FireOn or FireOff is always enabled);
 * - HonourExit while a longer strike timer is running, as a whole-state step;
 * - the Boolean ASSUMEs TLC enforces on the four switches.
 */
import { explore, STR1_DESIGN, str1Spec, type Spec, type Str1Constants, type Str1State } from "../src";

const action = (spec: Spec<Str1State>, name: string) => spec.actions.find((a) => a.name === name)!;

describe("action properties: a synthetic negative fixture", () => {
  // From the design's initial state, BadFire raises the fire alarm and, in the same step, starts the strike timer with
  // a card as the cause. TLA+'s FireOn never does that; this action exists only to break FireDoesNotUnlock.
  const withBadFire = (properties?: readonly string[]): Spec<Str1State> => {
    const spec = str1Spec(STR1_DESIGN, properties ? { properties } : {});
    const badFire = { name: "BadFire", next: (s: Str1State) => (s.fire ? [] : [{ ...s, fire: true, strikeLeft: 4, cause: "card" as const }]) };
    return { ...spec, actions: [badFire] };
  };

  it("BadFire keeps every invariant but breaks FireDoesNotUnlock: exactly one violation, an action one, two states long", () => {
    const x = explore(withBadFire());
    expect([x.complete, x.distinct]).toEqual([true, 2]);
    expect(x.violations.map((v) => [v.kind, v.property, v.trace.map((t) => t.action)])).toEqual([["action", "FireDoesNotUnlock", [null, "BadFire"]]]);
    expect(x.violations[0]!.trace[1]!.state).toEqual({ ...str1Spec(STR1_DESIGN).init[0]!, fire: true, strikeLeft: 4, cause: "card" });
  });

  it("with the action property left out, the same step goes unreported (the check is what catches it)", () => {
    expect(explore(withBadFire([])).violations).toEqual([]);
  });

  it("the real FireOn from the same state changes only the alarm, and FireDoesNotUnlock holds on it", () => {
    const spec = str1Spec(STR1_DESIGN);
    const init = spec.init[0]!;
    const [next] = action(spec, "FireOn").next(init);
    expect(next).toEqual({ ...init, fire: true });
    expect(spec.actionProperties.map((p) => [p.name, p.holds(init, next!)])).toEqual([["FireDoesNotUnlock", true]]);
  });
});

describe("deadlock: reported only when asked, as TLC does by default", () => {
  interface X extends Record<string, number> {
    readonly x: number;
  }
  const oneState = (moves: (s: X) => readonly X[]): Spec<X> => ({
    variables: ["x"],
    init: [{ x: 0 }],
    actions: [{ name: "Move", next: moves }],
    invariants: [],
    actionProperties: [],
  });

  it("a state with no successor: complete and silent by default, a Deadlock violation with checkDeadlock", () => {
    const stuck = oneState(() => []);
    const quiet = explore(stuck);
    expect([quiet.complete, quiet.generated, quiet.distinct, quiet.depth, quiet.violations]).toEqual([true, 1, 1, 1, []]);
    const asked = explore(stuck, { checkDeadlock: true });
    expect(asked.violations).toEqual([{ property: "Deadlock", kind: "deadlock", trace: [{ action: null, state: { x: 0 } }] }]);
    expect(explore(stuck, { checkDeadlock: true, stopAtFirstViolation: true }).complete).toBe(false);
  });

  it("a state whose only move is to stay put is not a deadlock, and its self-loop is generated (2 states, as TLC counts)", () => {
    const x = explore(oneState((s) => [s]), { checkDeadlock: true });
    expect([x.complete, x.generated, x.distinct, x.violations]).toEqual([true, 2, 1, []]);
  });
});

describe("STR-1 port: whole-state steps", () => {
  it("HonourExit while a longer strike timer runs keeps the longer one, and changes only the exit request and the cause", () => {
    const spec = str1Spec({ ...STR1_DESIGN, StrikeTime: 8, EntryWindow: 3, ExitUnlock: 6 });
    let state = spec.init[0]!;
    for (const name of ["Card", "InsideOpen"]) state = action(spec, name).next(state)[0]!;
    expect([state.strikeLeft, state.exitReq]).toEqual([8, "inside"]);
    const next = action(spec, "HonourExit").next(state);
    expect(next).toEqual([{ ...state, exitReq: "none", cause: "inside" }]);
  });

  it("HonourExit with a shorter strike timer running raises it to ExitUnlock", () => {
    const spec = str1Spec({ ...STR1_DESIGN, StrikeTime: 2, EntryWindow: 1, ExitUnlock: 6 });
    let state = spec.init[0]!;
    for (const name of ["Card", "InsideOpen"]) state = action(spec, name).next(state)[0]!;
    expect(action(spec, "HonourExit").next(state)).toEqual([{ ...state, strikeLeft: 6, exitReq: "none", cause: "inside" }]);
  });
});

describe("STR-1 ASSUME: the four switches are Booleans", () => {
  it.each([
    ["StrikeFailSecure", 1],
    ["StrikeFailSecure", "FALSE"],
    ["WrongRexInput", 0],
    ["OutsideToRex", null],
    ["ElectrifiedInside", "TRUE"],
  ] as const)("%s = %p is refused, as TLC refuses it at ASSUME", (key, value) => {
    const c = { ...STR1_DESIGN, [key]: value } as unknown as Str1Constants;
    expect(() => str1Spec(c)).toThrow(`STR-1 ASSUME fails: ${key} must be Boolean`);
  });

  it("timers stay whole numbers above 0", () => {
    for (const bad of [0, 1.5, -2]) expect(() => str1Spec({ ...STR1_DESIGN, ExitUnlock: bad })).toThrow(/ExitUnlock must be a whole number/);
  });
});
