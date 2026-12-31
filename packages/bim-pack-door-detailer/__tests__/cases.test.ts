/**
 * @jest-environment node
 *
 * Each configuration checked the way TLC checks it: the cfg's own invariants and properties, deadlock checked (TLC's
 * default; no case cfg turns it off), stopping at the first violation. Every expected verdict is the exact property
 * cases.json names, with a counterexample of TLC's length.
 *
 * Every opening's TLC receipt is required (STR-1's from the P8 round; MOR-1's, STA-1's and CLS-1's from the step 2 run:
 * TLC 2.19, Colab CPU, 4 Dec 2026; MAG-1's and ELR-2's from the step 3 and step 4 runs, 6 Dec 2026), and its
 * counterexamples and counts must be the explorer's, state for state. An opening still waiting on its run (graph/PENDING-TLC.md) lists its receipt checks
 * as todos.
 */
import { existsSync } from "node:fs";
import { explore, MODEL_IDS, OPENING_MODELS, type ModelId } from "../src";
import { loadCases, loadReceipt, openingDir, pendingFile, type CaseRow } from "./helpers/formal";

/** cases.json, opening by opening: [case, expected kind, property]. */
const EXPECTED: Readonly<Record<ModelId, readonly (readonly [string, string, string | null])[]>> = {
  "STR-1": [
    ["design", "pass", null],
    ["wrong-rex-input", "invariant", "NoFalseForcedDoorAlarm"],
    ["outside-to-rex", "invariant", "AuthorizedRelease"],
    ["wrong-strike-mode", "invariant", "SecureAtRest"],
    ["wrong-inside-lock", "invariant", "FreeEgress"],
    ["unequal-timers", "pass", null],
  ],
  "MOR-1": [
    ["design", "pass", null],
    ["ept-open", "invariant", "EntryCommandDelivered"],
    ["both-levers-controlled", "invariant", "FreeEgress"],
    ["wrong-rex-input", "invariant", "NoFalseForcedDoorAlarm"],
    ["egress-with-ept-fault", "pass", null],
    ["unequal-timers", "pass", null],
  ],
  "STA-1": [
    ["design", "pass", null],
    ["fire-wrong-side", "invariant", "FireReentry"],
    ["wrong-eu-mode", "invariant", "FireReentry"],
    ["ept-open", "invariant", "SecureAtRest"],
    ["both-levers-controlled", "invariant", "FreeEgress"],
    ["unequal-timers", "pass", null],
  ],
  "CLS-1": [
    ["design", "pass", null],
    ["rex-unlocks", "invariant", "LockdownBlocksElectricalEntry"],
    ["card-bypasses-lockdown", "invariant", "LockdownBlocksElectricalEntry"],
    ["restart-clears-lockdown", "invariant", "LockCommandRetained"],
    ["both-levers-controlled", "invariant", "FreeEgress"],
  ],
  "MAG-1": [
    ["design", "pass", null],
    ["rex-wrong-input", "invariant", "PIRRelease"],
    ["button-bypassed", "invariant", "FreeEgress"],
    ["fire-wrong-side", "invariant", "FireRelease"],
    ["sensor-fail-secure", "invariant", "SensorLossRelease"],
    ["unequal-timers", "pass", null],
  ],
  "ELR-2": [
    ["design", "pass", null],
    ["ept-open", "invariant", "RequestServedByBound"],
    ["fire-bypass", "invariant", "FireRelatches"],
    ["mechanically-dogged", "invariant", "FireRelatches"],
    ["outside-wired-to-rex", "invariant", "NoUnauthorizedRetraction"],
    ["retraction-exceeds-grant", "invariant", "RequestServedByBound"],
    ["stroke-restart", "pass", null],
  ],
};

/** Pass cases other than design, and the constants each may change from design.cfg (MAG-1 names its timers apart). */
const SUPPORTING: Readonly<Record<string, readonly string[]>> = {
  "unequal-timers": ["StrikeTime", "EntryWindow", "ExitUnlock"],
  "egress-with-ept-fault": ["AllowEPTBreak"],
  "MAG-1/unequal-timers": ["GrantTicks", "RexTicks", "PushTicks"],
  // design.cfg's constants, checking NewStrokeStartsAtZero alone.
  "ELR-2/stroke-restart": [],
};
/** The one fault that is a timer, not a switch. */
const TIMER_FAULT: Readonly<Record<string, string>> = { "ELR-2/retraction-exceeds-grant": "StrikeTime" };
const supporting = (id: ModelId, short: string) => SUPPORTING[`${id}/${short}`] ?? SUPPORTING[short];

const OPENINGS = MODEL_IDS.map((id) => ({ id, model: OPENING_MODELS[id], dir: openingDir(id), cases: loadCases(openingDir(id)) }));

describe.each(OPENINGS)("$id cases, checked as TLC checks them", ({ id, model, dir, cases }) => {
  const checkLikeTlc = (cfg: CaseRow["cfg"]) =>
    explore(model.spec(cfg.constants, { invariants: cfg.invariants, properties: cfg.properties }), { stopAtFirstViolation: true, checkDeadlock: true });
  const design = cases.find((c) => c.short === "design")!.cfg;

  it("cases.json lists the expected verdicts", () => {
    expect(cases.map((c) => [c.short, c.expected.kind, c.expected.name ?? null])).toEqual(EXPECTED[id]);
  });

  it("design.cfg's constants and checks are the ones the port and the rules use", () => {
    expect(design.constants).toEqual(model.design);
    expect([design.invariants, design.properties]).toEqual([[...model.designInvariants], [...model.designProperties]]);
  });

  it.each(cases.filter((c) => c.expected.kind === "pass").map((c) => [c.short, c] as const))("%s passes: the whole graph explored, every check holds, no deadlock", (_, c) => {
    const x = checkLikeTlc(c.cfg);
    expect([x.complete, x.violations, x.distinct]).toEqual([true, [], c.completeGraph.states]);
  });

  it.each(cases.map((c) => [c.short, c] as const))("%s: no reachable state deadlocks (complete graph, deadlock checked)", (_, c) => {
    const x = explore(model.spec(c.cfg.constants, { invariants: [], properties: [] }), { checkDeadlock: true });
    expect([x.complete, x.violations]).toEqual([true, []]);
  });

  it.each(cases.filter((c) => c.expected.kind !== "pass").map((c) => [c.short, c] as const))("%s: reproduces its expected violation with TLC's witness length", (_, c) => {
    const x = checkLikeTlc(c.cfg);
    expect(x.complete).toBe(false);
    expect(x.violations.map((v) => [v.kind, v.property, v.trace.length])).toEqual([[c.expected.kind, c.expected.name, c.expected.witnessStates]]);
  });

  it("each fault breaks only its own switch or timer; each supporting pass case changes only what it names, and checks a subset of design's", () => {
    const changed = (c: CaseRow) => Object.keys(design.constants).filter((k) => design.constants[k] !== c.cfg.constants[k]);
    for (const c of cases.filter((k) => k.expected.kind !== "pass")) {
      const timer = TIMER_FAULT[`${id}/${c.short}`];
      if (timer) expect([c.short, changed(c)]).toEqual([c.short, [timer]]);
      else expect([c.short, changed(c).length, model.switches.includes(changed(c)[0]!)]).toEqual([c.short, 1, true]);
    }
    for (const c of cases.filter((k) => k.expected.kind === "pass" && k.short !== "design")) {
      expect([c.short, changed(c)]).toEqual([c.short, supporting(id, c.short)]);
      expect(c.cfg.invariants.every((n) => design.invariants.includes(n)) && c.cfg.properties.every((n) => design.properties.includes(n))).toBe(true);
    }
  });

  if (existsSync(pendingFile(dir))) {
    it.todo(`${id}: TLC's receipt, its counterexamples state for state and its counts (waits on the TLC run)`);
    return;
  }

  const receipt = loadReceipt(dir);

  it("TLC's receipt is committed (mandatory)", () => {
    expect(receipt).not.toBeNull();
  });

  it("every counterexample is TLC's own, action for action and state for state", () => {
    for (const c of cases.filter((k) => k.expected.kind !== "pass")) {
      const tlc = receipt!.cases.find((k) => k.id === c.short)!;
      const ours = checkLikeTlc(c.cfg).violations[0]!;
      expect([c.short, tlc.actual.name, tlc.traceStates]).toEqual([c.short, ours.property, ours.trace.length]);
      expect(tlc.trace.map((s) => [s.action, s.state])).toEqual(ours.trace.map((s) => [s.action, s.state]));
    }
  });

  it("where TLC printed its counts, the explorer's are the same; TLC prints none for a failure among the initial states", () => {
    for (const c of cases) {
      const tlc = receipt!.cases.find((k) => k.id === c.short)!;
      const ours = checkLikeTlc(c.cfg);
      const initialFailure = ours.violations[0]?.trace.length === 1;
      // Those runs record null: the explorer's 1/1 there is not a TLC measurement.
      expect([c.short, tlc.generated, tlc.distinct]).toEqual(initialFailure ? [c.short, null, null] : [c.short, ours.generated, ours.distinct]);
    }
  });
});
