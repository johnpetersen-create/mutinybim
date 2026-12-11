/**
 * MAG-1 as a `Spec`: a literal port of formal/parts/MAG1Opening.tla and the parts it instantiates (Supply three times,
 * Panel, RexSensor, TimedExitButton, FireAlarmRelay, MagLock). A fail-safe mag lock on the frame: a PIR exit sensor
 * and an independent timed push button break the lock's final DC directly, a latching fire relay cuts main and
 * standby, and loss of all power releases it. A card grant releases it through the controller's lock relay. A
 * synthetic generic opening: hardware classes only.
 *
 * Each definition below names the TLA+ definition it ports.
 *
 * One thing the port copies from TLC on purpose: where an action's guard is a disjunction, TLC follows each true
 * disjunct as its own branch, so it produces the same successor once per true disjunct and counts each one in "states
 * generated" (TLC's `-dump dot` writes each one as an edge too). Card's guard is the controller's `powered`, which is
 * `Bus == mainPower \/ batteryPower`; Motion's is the sensor's `powered`, `Bus /\ sensorFeed`. So with both supplies
 * on, Card and Motion each give two identical successors. Every other guard here is a conjunction, a negation or an
 * IF, which TLC evaluates to one value. The earlier project's TLC counts for MAG-1 (375,179 generated for 35,184
 * distinct states in design.cfg, and 4, 10 and 11 generated on the way to three of its counterexamples) are only
 * reached this way.
 *
 * TLC's own MAG-1 graphs (the step 3 run, TLC 2.19, Colab CPU, 6 Dec 2026, 6 configurations) are pinned by hash in
 * formal/openings/MAG-1/results.json, and the graph gate holds this port to them, repeated edges included.
 */
import { enabled, type Action, type Spec } from "../explore";
import { pickChecks, type ModelOptions } from "./common";

/** The module's CONSTANTS. Timers count ticks of 0.5 s. */
export interface Mag1Constants {
  /** The controller's lock relay time on a card grant (Panel's StrikeTime). */
  readonly GrantTicks: number;
  /** The PIR sensor's relay hold time after a detection (RexSensor's HoldTicks). */
  readonly RexTicks: number;
  /** The push button's release time after a press (TimedExitButton's HoldTicks). */
  readonly PushTicks: number;
  /** Fault: the sensor's contact lands on an indication input, so it never breaks lock power. */
  readonly RexWrongInput: boolean;
  /** Fault: the button is only a controller input, not a direct break in the lock's final power. */
  readonly ButtonBypassed: boolean;
  /** Fault: the fire relay cuts the main supply before the standby join, so the battery keeps feeding the lock. */
  readonly FireWrongSide: boolean;
  /** The sensor's relay releases (TRUE) or holds (FALSE) when the sensor loses its own power. */
  readonly RexFailSafe: boolean;
}

/** The module's VARIABLES. */
export interface Mag1State {
  readonly [k: string]: boolean | number | string;
  readonly mainPower: boolean;
  readonly batteryPower: boolean;
  readonly sensorFeed: boolean;
  readonly fire: boolean;
  readonly fireLatch: boolean;
  readonly doorClosed: boolean;
  readonly strikeLeft: number;
  readonly entryLeft: number;
  readonly exitReq: "none";
  readonly cause: "none" | "card";
  readonly rexLeft: number;
  readonly buttonDown: boolean;
  readonly buttonLeft: number;
}

export const MAG1_VARIABLES = ["mainPower", "batteryPower", "sensorFeed", "fire", "fireLatch", "doorClosed", "strikeLeft", "entryLeft", "exitReq", "cause", "rexLeft", "buttonDown", "buttonLeft"] as const;

/** design.cfg's constants. */
export const MAG1_DESIGN: Mag1Constants = { GrantTicks: 2, RexTicks: 2, PushTicks: 60, RexWrongInput: false, ButtonBypassed: false, FireWrongSide: false, RexFailSafe: true };

/** design.cfg's checks, in its order (a test holds this list to the file). MAG-1's design.cfg has no action property. */
export const MAG1_DESIGN_INVARIANTS = ["TypeOK", "FreeEgress", "FireRelease", "AllPowerLossRelease", "SensorLossRelease", "PIRRelease", "ButtonRelease", "SecureAtRest"] as const;
export const MAG1_DESIGN_PROPERTIES = [] as const;

export const MAG1_SWITCHES = ["RexWrongInput", "ButtonBypassed", "FireWrongSide", "RexFailSafe"] as const;
export const MAG1_TIMERS = ["GrantTicks", "RexTicks", "PushTicks"] as const;

/**
 * RexSensor's ASSUME (RexTicks a whole number above 0, RexFailSafe Boolean), plus the same for the other timers and
 * switches. TLC would run a GrantTicks or PushTicks of 0; the port refuses it, since no rule asks for one.
 */
export function checkMag1Constants(c: Mag1Constants): void {
  const r = c as unknown as Readonly<Record<string, unknown>>;
  for (const k of MAG1_TIMERS) {
    const v = r[k];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new Error(`MAG-1 ASSUME fails: ${k} must be a whole number of ticks above 0`);
  }
  for (const k of MAG1_SWITCHES) if (typeof r[k] !== "boolean") throw new Error(`MAG-1 ASSUME fails: ${k} must be Boolean`);
}

export function mag1Spec(c: Mag1Constants, options: ModelOptions = {}): Spec<Mag1State> {
  checkMag1Constants(c);
  const set = (s: Mag1State, ...changes: Partial<Mag1State>[]): Mag1State => Object.assign({}, s, ...changes) as Mag1State;
  const when = (guard: boolean, next: () => Mag1State): readonly Mag1State[] => (guard ? [next()] : []);
  /** One copy of the successor per true disjunct of `Bus` (see the header). */
  const perLiveSupply = (s: Mag1State, next: () => Mag1State): readonly Mag1State[] => {
    const n = (s.mainPower ? 1 : 0) + (s.batteryPower ? 1 : 0);
    if (n === 0) return [];
    const t = next();
    return n === 2 ? [t, t] : [t];
  };

  // Bus == mainPower \/ batteryPower
  const bus = (s: Mag1State) => s.mainPower || s.batteryPower;
  // Fire == INSTANCE FireAlarmRelay WITH latched <- fireLatch: Release == fire \/ latched; PowerPass == ~Release
  const fireRelease = (s: Mag1State) => s.fire || s.fireLatch;
  // Pnl == INSTANCE Panel WITH powered <- Bus, StrikeTime <- GrantTicks, EntryWindow <- 1, ExitUnlock <- 1, DropRequests <- FALSE
  const strikeRelay = (s: Mag1State) => bus(s) && s.strikeLeft > 0; // Pnl!StrikeRelay
  // Rex == INSTANCE RexSensor WITH powered <- (Bus /\ sensorFeed), activeLeft <- rexLeft, HoldTicks <- RexTicks, Retrigger <- TRUE, FailSafe <- RexFailSafe
  const rexPowered = (s: Mag1State) => bus(s) && s.sensorFeed;
  const rexRelease = (s: Mag1State) => (rexPowered(s) ? s.rexLeft > 0 : c.RexFailSafe); // Rex!Release
  // Button == INSTANCE TimedExitButton WITH powered <- Bus, pressed <- buttonDown, left <- buttonLeft, HoldTicks <- PushTicks
  const buttonRelease = (s: Mag1State) => s.buttonDown || (bus(s) && s.buttonLeft > 0); // Button!Release
  // FinalFeed == IF FireWrongSide THEN (mainPower /\ Fire!PowerPass) \/ batteryPower ELSE Bus /\ Fire!PowerPass
  const finalFeed = (s: Mag1State) => (c.FireWrongSide ? (s.mainPower && !fireRelease(s)) || s.batteryPower : bus(s) && !fireRelease(s));
  // Coil == FinalFeed /\ ~Pnl!StrikeRelay /\ (IF RexWrongInput THEN TRUE ELSE ~Rex!Release) /\ (IF ButtonBypassed THEN TRUE ELSE ~Button!Release)
  const coil = (s: Mag1State) => finalFeed(s) && !strikeRelay(s) && (c.RexWrongInput ? true : !rexRelease(s)) && (c.ButtonBypassed ? true : !buttonRelease(s));
  // Lock == INSTANCE MagLock WITH coil <- Coil: Released == ~coil; Holds == coil /\ doorClosed
  const released = (s: Mag1State) => !coil(s);
  const lockHolds = (s: Mag1State) => coil(s) && s.doorClosed;

  // Pnl!PowerLost /\ Rex!PowerLost /\ Button!PowerLost (the button stays as pressed or not)
  const ALL_POWER_LOST: Partial<Mag1State> = { strikeLeft: 0, entryLeft: 0, exitReq: "none", rexLeft: 0, buttonLeft: 0 };
  // Button!Press: pressed' = TRUE /\ left' = IF powered THEN HoldTicks ELSE 0
  const press = (s: Mag1State): Partial<Mag1State> => ({ buttonDown: true, buttonLeft: bus(s) ? c.PushTicks : 0 });

  const card: Action<Mag1State> = {
    name: "Card", // Pnl!Grant /\ UNCHANGED <<worldVars,rexLeft,buttonVars>>
    next: (s) => perLiveSupply(s, () => set(s, { strikeLeft: c.GrantTicks, entryLeft: 1, cause: "card" })),
  };
  const motion: Action<Mag1State> = {
    name: "Motion", // Rex!Detect (Retrigger <- TRUE) /\ UNCHANGED <<worldVars,panelVars,buttonVars>>
    next: (s) => (s.sensorFeed ? perLiveSupply(s, () => set(s, { rexLeft: c.RexTicks })) : []),
  };
  const pressExit: Action<Mag1State> = { name: "PressExit", next: (s) => [set(s, press(s))] }; // Button!Press
  const releaseExit: Action<Mag1State> = { name: "ReleaseExit", next: (s) => when(s.buttonDown, () => set(s, { buttonDown: false })) }; // Button!LetGo
  const exitByButton: Action<Mag1State> = {
    name: "ExitByButton", // doorClosed /\ Button!Press /\ UNCHANGED <<...>> /\ ~Coil' /\ doorClosed' = FALSE
    next: (s) => {
      if (!s.doorClosed) return [];
      const t = set(s, press(s), { doorClosed: false });
      return coil(t) ? [] : [t];
    },
  };
  const manualOpen: Action<Mag1State> = { name: "ManualOpen", next: (s) => when(s.doorClosed && released(s), () => set(s, { doorClosed: false })) };
  const close: Action<Mag1State> = { name: "Close", next: (s) => when(!s.doorClosed, () => set(s, { doorClosed: true })) };
  const mainLoss: Action<Mag1State> = {
    name: "MainLoss", // Main!Lose /\ IF batteryPower THEN UNCHANGED <<panelVars,rexLeft,buttonVars>> ELSE (all power lost)
    next: (s) => when(s.mainPower, () => set(s, { mainPower: false }, s.batteryPower ? {} : ALL_POWER_LOST)),
  };
  const mainReturn: Action<Mag1State> = { name: "MainReturn", next: (s) => when(!s.mainPower, () => set(s, { mainPower: true })) };
  const batteryLoss: Action<Mag1State> = {
    name: "BatteryLoss", // Battery!Lose /\ IF mainPower THEN UNCHANGED <<panelVars,rexLeft,buttonVars>> ELSE (all power lost)
    next: (s) => when(s.batteryPower, () => set(s, { batteryPower: false }, s.mainPower ? {} : ALL_POWER_LOST)),
  };
  const batteryReturn: Action<Mag1State> = { name: "BatteryReturn", next: (s) => when(!s.batteryPower, () => set(s, { batteryPower: true })) };
  const sensorLoss: Action<Mag1State> = { name: "SensorLoss", next: (s) => when(s.sensorFeed, () => set(s, { sensorFeed: false, rexLeft: 0 })) }; // SensorFeed!Lose /\ Rex!PowerLost
  const sensorReturn: Action<Mag1State> = { name: "SensorReturn", next: (s) => when(!s.sensorFeed, () => set(s, { sensorFeed: true })) };
  const fireOn: Action<Mag1State> = { name: "FireOn", next: (s) => when(!s.fire, () => set(s, { fire: true, fireLatch: true })) }; // ~fire /\ fire' = TRUE /\ Fire!Trip
  const fireOff: Action<Mag1State> = { name: "FireOff", next: (s) => when(s.fire, () => set(s, { fire: false })) }; // the latch stays
  const fireReset: Action<Mag1State> = { name: "FireReset", next: (s) => when(s.fireLatch && !s.fire, () => set(s, { fireLatch: false })) }; // fireLatch /\ Fire!Reset
  const tick: Action<Mag1State> = {
    name: "Tick", // Pnl!Tick /\ Rex!Tick /\ Button!Tick /\ UNCHANGED worldVars. exitReq is always "none", so Pnl!Tick's guard holds.
    next: (s) => [
      set(s, {
        strikeLeft: s.strikeLeft > 0 ? s.strikeLeft - 1 : 0,
        entryLeft: s.entryLeft > 0 ? s.entryLeft - 1 : 0,
        rexLeft: rexPowered(s) && s.rexLeft > 0 ? s.rexLeft - 1 : 0,
        buttonLeft: bus(s) && s.buttonLeft > 0 ? s.buttonLeft - 1 : 0,
      }),
    ],
  };

  const isInt = (v: number, hi: number) => Number.isInteger(v) && v >= 0 && v <= hi;
  const invariants: Record<string, (s: Mag1State) => boolean> = {
    TypeOK: (s) =>
      ["mainPower", "batteryPower", "sensorFeed", "fire", "fireLatch", "doorClosed", "buttonDown"].every((k) => typeof s[k] === "boolean") &&
      isInt(s.buttonLeft, c.PushTicks) && isInt(s.rexLeft, c.RexTicks) && isInt(s.strikeLeft, c.GrantTicks) && isInt(s.entryLeft, 1) &&
      s.exitReq === "none" && (s.cause === "none" || s.cause === "card"),
    FreeEgress: (s) => !s.doorClosed || enabled(exitByButton, s),
    FireRelease: (s) => !fireRelease(s) || released(s),
    AllPowerLossRelease: (s) => bus(s) || released(s),
    SensorLossRelease: (s) => rexPowered(s) || released(s),
    PIRRelease: (s) => !rexRelease(s) || released(s),
    ButtonRelease: (s) => !buttonRelease(s) || released(s),
    SecureAtRest: (s) =>
      !(s.doorClosed && bus(s) && s.sensorFeed && !fireRelease(s) && s.strikeLeft === 0 && s.rexLeft === 0 && !s.buttonDown && s.buttonLeft === 0) || lockHolds(s),
  };

  return {
    variables: MAG1_VARIABLES,
    // Init == Main!Init /\ Battery!Init /\ SensorFeed!Init /\ Pnl!Init /\ Rex!Init /\ Button!Init /\ Fire!Init /\ fire = FALSE /\ doorClosed = TRUE
    init: [{ mainPower: true, batteryPower: true, sensorFeed: true, fire: false, fireLatch: false, doorClosed: true, strikeLeft: 0, entryLeft: 0, exitReq: "none", cause: "none", rexLeft: 0, buttonDown: false, buttonLeft: 0 }],
    actions: [card, motion, pressExit, releaseExit, exitByButton, manualOpen, close, mainLoss, mainReturn, batteryLoss, batteryReturn, sensorLoss, sensorReturn, fireOn, fireOff, fireReset, tick],
    ...pickChecks("MAG-1", invariants, {}, options.invariants ?? MAG1_DESIGN_INVARIANTS, options.properties ?? MAG1_DESIGN_PROPERTIES),
  };
}
