/** The screen session lane of protocol/verify.mjs: rules, broken-rule controls and witnesses. */

export const moduleName = "ScreenSession";
export const claimItem = 12;
export const assertionId = "screen-session-model";

export const bounds =
  "One screen session at a time, two runs, two looks, two batches of up to two inputs, two sends in all, " +
  "one structural screen change, a three-tick wall limit and a two-tick idle limit.";

export const assumptions = [
  "This is the intended driver contract from issue 3449. No driver code exists yet, so no implementation is checked.",
  "Time is a discrete tick and the limit check runs in the same step as the tick.",
  "One input is in flight at a time. A structural change or a new look interrupts the batch planned before it.",
];

// Each rule is an invariant of the unmodified model.
export const invariants = [
  "TypeOK",
  "StopLatches",
  "NoLateInput",
  "NoSilentResume",
  "FreshAtSend",
  "WithinLimits",
  "RepaintIsNotDelivery",
  "CleanStop",
  "ApprovalStaysHuman",
];

// Each mutant removes or weakens one rule. TLC must report that rule's violation.
export const mutants = [
  ["refocus-reopens", "StopLatches"],
  ["send-after-stop", "NoLateInput"],
  ["resume-after-look", "NoSilentResume"],
  ["stale-view", "FreshAtSend"],
  ["no-idle-check", "WithinLimits"],
  ["repaint-confirms", "RepaintIsNotDelivery"],
  ["no-drain", "CleanStop"],
  ["agent-approves", "ApprovalStaysHuman"],
];

// Negated reachability predicates of the unmodified model: TLC must reach each one.
export const witnesses = [
  "WitnessConfirmedInput",
  "WitnessUnverifiedRepaint",
  "WitnessStopAfterInput",
  "WitnessStopAfterResult",
  "WitnessFreshBatchAfterInterrupt",
  "WitnessRestart",
  "WitnessIdleExpiry",
];
