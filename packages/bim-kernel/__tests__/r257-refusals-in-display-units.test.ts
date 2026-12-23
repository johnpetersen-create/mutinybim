/**
 * @jest-environment node
 *
 * Issue #257: a refusal prints its lengths in the units the model is shown
 * in (`settings.unitSystem`; feet and inches when it has none), never mixes
 * millimetres with feet in one sentence, and never prints a float tail.
 *
 * Each case is a sentence reproduced on `main` before the change:
 * - a 6 ft door on a 16 ft wall: "The door is 1829 mm wide … the wall is 4877 mm long"
 * - a markup off a 36 x 24 in sheet: "… the 914.4 × 609.5999999999999 mm sheet bounds."
 * - a split 100 mm from a duct's end: "… at 0.33 ft leaves a piece shorter than 150 mm …"
 * - two fittings 49 mm over each other on a pipe: "… overlap on the … by 49 mm …"
 */
import { DEFAULT_SETTINGS, applyChangeset, buildPointReads, executeCommand, incrementalValidationStats, issuesOf, lengthText, offerValidationState, paperSizeText, planCommit, readModelSettings, unitSystemOf, validationStateOf, validationStateStats, withUpgradePolicy, type Changeset, type Command, type ModelSettings, type ModelState } from "../src";
import { FT, IN, K15Model, PVC, SA, SAN, WC } from "./k15-fixtures";

const METRIC: ModelSettings = { ...DEFAULT_SETTINGS, unitSystem: "metric" };

function refusedOn(model: ModelState, command: Command): string {
  return refusalOn(model, command).message;
}

function refusalOn(model: ModelState, command: Command): { code: string; message: string } {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (r.ok) throw new Error(`expected ${command.type} to be refused`);
  return { code: r.error.code, message: r.error.message };
}

function withSettings(m: K15Model, settings: ModelSettings): ModelState {
  return { ...m.head, settings };
}

/** A 16 ft wall on Level 1. */
function wallModel(): K15Model {
  const m = new K15Model();
  m.ok({ type: "create_element", elementId: "w-1", kind: "wall", levelId: "lvl-1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 16 * FT, y: 0 } } } as Command);
  return m;
}

const DOOR: Command = { type: "create_hosted", elementId: "d-1", kind: "opening", openingType: "door", hostId: "w-1", s: 14 * FT, side: 1, size: { widthMm: 6 * FT } } as Command;
const METRIC_COMMAND: Command = { type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" };

function decide(head: ModelState, command: Command, actorId = "designer", history: readonly Changeset[] = []) {
  return planCommit(head, [], {
    idempotencyKey: `${actorId}-${head.revision}-${command.type}`, baseRevision: head.revision,
    actor: { id: actorId, name: actorId, kind: "human" }, command,
  }, undefined, history);
}

function committed(result: ReturnType<typeof decide>) {
  if (!result.ok) throw new Error(result.error.message);
  return result;
}

describe("r257 refusals in display units", () => {
  it("the helper: feet and inches to 1/16\" by default, whole millimetres on a metric model", () => {
    expect(lengthText(6 * FT)).toBe(`6'-0"`);
    expect(lengthText(49)).toBe(`0'-1 15/16"`);
    expect(lengthText(1828.8, "metric")).toBe("1 829 mm");
    expect(paperSizeText(914.4, 609.5999999999999)).toBe(`36" x 24"`);
    expect(paperSizeText(914.4, 609.5999999999999, "metric")).toBe("914 x 610 mm");
    expect(unitSystemOf({ settings: DEFAULT_SETTINGS })).toBe("imperial");
    expect(unitSystemOf({ settings: METRIC })).toBe("metric");
    expect(unitSystemOf(null)).toBe("imperial");
  });

  it("a model's unit system survives being read back from storage, and a bad one is dropped", () => {
    expect(readModelSettings(JSON.stringify(METRIC)).unitSystem).toBe("metric");
    expect(readModelSettings({ ...DEFAULT_SETTINGS, unitSystem: "furlongs" }).unitSystem).toBeUndefined();
  });

  it("commits the chosen units without model geometry edits and sends them to another reader", () => {
    const before = wallModel().head;
    const saved = committed(decide(before, METRIC_COMMAND));
    const replica = applyChangeset(before, JSON.parse(JSON.stringify(saved.changeset)) as Changeset);
    expect(saved.changeset.elements).toEqual([]);
    expect(saved.changeset.settings?.unitSystem).toBe("metric");
    expect(saved.changeset.beforeSettings).toEqual(before.settings);
    expect(replica.elements).toEqual(before.elements);
    expect(replica.connections).toEqual(before.connections);
    expect(refusedOn(replica, DOOR)).toContain("The door is 1 829 mm wide");
    expect(decide(saved.model, METRIC_COMMAND)).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(decide(before, { type: "set_model_unit_system", expected: "imperial", unitSystem: "imperial" })).toMatchObject({ ok: false, error: { code: "invalid_value" } });
  });

  it("preserves, rewords and persists existing issues without a full recheck of a warm model", () => {
    const m = wallModel();
    m.ok({ type: "create_element", kind: "wall", elementId: "w-2", levelId: "lvl-1",
      placement: { kind: "line", start: { x: 0, y: 1_000 }, end: { x: 2_000, y: 1_000 } } } as Command);
    const before = m.head;
    const wall = before.elements["w-1"];
    if (wall?.kind !== "wall") throw new Error("expected a wall");
    // A previous import left this wall short. Changing the wording must not repair or hide it.
    const shortWall = { ...wall, end: { ...wall.end, x: 20 } };
    const broken = { ...before, elements: { ...before.elements, [wall.id]: shortWall } };
    const imperial = issuesOf(broken);
    expect(imperial).toEqual([expect.objectContaining({ code: "min_straight_length", message: expect.stringContaining(`0'-0 13/16"`) })]);
    expect(buildPointReads(broken)).toBe(true);
    const start = incrementalValidationStats();
    const saved = committed(decide(broken, METRIC_COMMAND));
    expect(saved.changeset.elements).toEqual([]);
    expect(saved.model.elements[wall.id]).toEqual(shortWall);

    const metric = issuesOf(saved.model);
    expect(metric).toEqual([{ ...imperial[0], message: expect.stringContaining("20 mm long") }]);
    expect(issuesOf(broken)).toBe(imperial);
    expect(validationStateOf(saved.model, "check-units")).toMatchObject({ issues: metric, units: { elements: [wall.id] } });
    expect(incrementalValidationStats()).toMatchObject({ coldPasses: start.coldPasses, fullPasses: start.fullPasses });

    const reopened = JSON.parse(JSON.stringify(saved.model)) as ModelState;
    const persisted = JSON.parse(JSON.stringify(validationStateOf(saved.model, "check-units"))) as unknown;
    const adoption = validationStateStats().adopted;
    offerValidationState(reopened, persisted, "check-units");
    expect(issuesOf(reopened)).toEqual(metric);
    expect(validationStateStats().adopted).toBe(adoption + 1);
    const incremental = incrementalValidationStats();
    const unrelated = committed(decide(reopened, { type: "move_wall", wallId: "w-2", delta: { x: 0, y: 500 } }));
    expect(issuesOf(unrelated.model)).toEqual(metric);
    expect(refusalOn(unrelated.model, { type: "move_wall", wallId: wall.id, delta: { x: 0, y: 500 } }).message).toContain('an open issue');
    expect(incrementalValidationStats()).toMatchObject({ coldPasses: incremental.coldPasses, fullPasses: incremental.fullPasses });

    const undo = committed(decide(unrelated.model, { type: "undo", revision: saved.model.revision }, "designer", [saved.changeset, unrelated.changeset]));
    expect(issuesOf(undo.model)).toEqual(imperial);
    expect(validationStateOf(undo.model, "check-units")).toMatchObject({ issues: imperial });
    const redo = committed(decide(undo.model, { type: "undo", revision: undo.model.revision }, "designer", [saved.changeset, unrelated.changeset, undo.changeset]));
    expect(issuesOf(redo.model)).toEqual(metric);
    const strict = committed(decide(redo.model, { type: "set_strict_provenance", enabled: true }));
    expect(issuesOf(strict.model)).toEqual(metric);
    expect(incrementalValidationStats()).toMatchObject({ coldPasses: incremental.coldPasses, fullPasses: incremental.fullPasses });
    const replica = applyChangeset(broken, saved.changeset);
    expect(issuesOf(replica)).toEqual(metric);
  });

  it("does not claim the settings command repaired stale derived geometry", () => {
    const m = wallModel();
    m.ok({ ...DOOR, s: 8 * FT } as Command);
    const door = m.head.elements["d-1"];
    if (door?.kind !== "opening") throw new Error("expected a door");
    const staleDoor = { ...door, position: { x: 0, y: 0 } };
    const stale = { ...m.head, elements: { ...m.head.elements, [door.id]: staleDoor } };
    expect(issuesOf(stale)).toEqual([]);
    expect(buildPointReads(stale)).toBe(true);
    expect(validationStateOf(stale, "check-units")).toMatchObject({ consistent: false });
    const saved = committed(decide(stale, METRIC_COMMAND));
    expect(saved.changeset.elements).toEqual([]);
    expect(saved.model.elements[door.id]).toEqual(staleDoor);
    expect(validationStateOf(saved.model, "check-units")).toMatchObject({ consistent: false, issues: [] });
  });

  it("undo restores legacy feet and inches without reverting someone else's provenance setting", () => {
    const before = wallModel().head;
    const first = committed(decide(before, METRIC_COMMAND));
    const second = committed(decide(first.model, { type: "set_strict_provenance", enabled: true }, "reviewer"));
    const target: Command = { type: "undo", revision: first.model.revision };
    const history = JSON.parse(JSON.stringify([first.changeset, second.changeset])) as Changeset[];
    const reverted = committed(decide(second.model, target, "designer", history));
    expect(reverted.model.settings).toEqual({ ...before.settings, strictProvenance: true });
    expect(unitSystemOf(reverted.model)).toBe("imperial");
  });

  it("cannot undo an old units choice over someone else's newer units choice", () => {
    const first = committed(decide(wallModel().head, METRIC_COMMAND));
    const second = committed(decide(first.model, { type: "set_model_unit_system", expected: "metric", unitSystem: "imperial" }, "reviewer"));
    expect(decide(second.model, { type: "undo", revision: first.model.revision }, "designer", [first.changeset, second.changeset]))
      .toMatchObject({ ok: false, error: { code: "undo_refused" } });
  });

  it("a door too wide for its wall: feet and inches on an imperial model, millimetres on a metric one", () => {
    const m = wallModel();
    expect(m.refused(DOOR)).toBe(`The door is 6'-0" wide and doesn't fit there: the wall is 16'-0" long. Move it along the wall or make it narrower`);
    expect(refusedOn(withSettings(m, METRIC), DOOR)).toBe("The door is 1 829 mm wide and doesn't fit there: the wall is 4 877 mm long. Move it along the wall or make it narrower");
  });

  it("a markup off the sheet names the sheet's size without a float tail", () => {
    const m = new K15Model();
    m.ok({ type: "create_sheet", sheetId: "sheet-1", number: "E-601", name: "Panel schedules" } as Command);
    const markup = { type: "add_sheet_markup", itemId: "mk-1", sheetId: "sheet-1", points: [{ x: 1200, y: 300 }, { x: 1300, y: 320 }], markup: { tool: "marker", color: "#dc2626", widthMm: 2.4, status: "open" } } as Command;
    const imperial = m.refused(markup);
    expect(imperial).not.toMatch(/\d\.\d{4,}/);
    expect(imperial).toBe(`Markup stroke falls outside the 36" x 24" sheet.`);
    expect(refusedOn(withSettings(m, METRIC), markup)).toBe("Markup stroke falls outside the 914 x 610 mm sheet.");
  });

  it("a split too near a duct's end reads in one unit", () => {
    const m = new K15Model();
    m.ok({ type: "route_run", idPrefix: "sa", levelId: "lvl-1", domain: "duct", size: { shape: "rect", width: 46 * IN, height: 12 * IN }, elevationMm: 10 * FT, system: SA, points: [{ x: 0, y: 0 }, { x: 30 * FT, y: 0 }] });
    const split = { type: "split_run", idPrefix: "cut", segmentId: "sa-s1", atMm: 100 } as Command;
    const imperial = m.refused(split);
    expect(imperial).not.toMatch(/\bmm\b|\d ft\b/);
    expect(imperial).toMatch(/^Splitting the 46"x12" supply air duct at 0'-3 15\/16" leaves a piece shorter than 0'-5 15\/16"; split at least that far from each end$/);
    expect(refusedOn(withSettings(m, METRIC), split)).toMatch(/at 100 mm leaves a piece shorter than 150 mm;/);
  });

  it("a bound given as advice rounds the safe way: following it is not refused again", () => {
    // 150 mm is 5.906": to the nearest 1/16" that is 5 7/8" (149.2 mm), which is still too short.
    expect(lengthText(150)).toBe(`0'-5 7/8"`);
    expect(lengthText(150, "imperial", { round: "up" })).toBe(`0'-5 15/16"`);
    expect(lengthText(150, "imperial", { round: "down" })).toBe(`0'-5 7/8"`);
    expect(lengthText(6 * IN, "imperial", { round: "up" })).toBe(`0'-6"`);
    expect(lengthText(6 * IN, "imperial", { round: "down" })).toBe(`0'-6"`);
    expect(lengthText(152.4, "metric", { round: "up" })).toBe("153 mm");
    expect(lengthText(152.4, "metric", { round: "down" })).toBe("152 mm");
    expect(lengthText(150, "metric", { round: "up" })).toBe("150 mm");

    const m = new K15Model();
    m.ok({ type: "route_run", idPrefix: "sa", levelId: "lvl-1", domain: "duct", size: { shape: "rect", width: 46 * IN, height: 12 * IN }, elevationMm: 10 * FT, system: SA, points: [{ x: 0, y: 0 }, { x: 30 * FT, y: 0 }] });
    const advice = m.refused({ type: "split_run", idPrefix: "cut", segmentId: "sa-s1", atMm: 100 } as Command);
    expect(advice).toContain(`shorter than 0'-5 15/16"; split at least that far`);
    // Split exactly as far as the sentence says: 5 15/16".
    m.ok({ type: "split_run", idPrefix: "cut", segmentId: "sa-s1", atMm: (5 + 15 / 16) * IN } as Command);
  });

  it("a leg shorter than the shortest straight piece is refused as min_straight_length in either unit system", () => {
    // The code must not depend on how the sentence prints the length: the editor's
    // short-leg preview reads the code.
    const m = new K15Model();
    const shortLeg = { type: "route_run", idPrefix: "sa", levelId: "lvl-1", domain: "duct", size: { shape: "round", diameter: 10 * IN }, elevationMm: 10 * FT, system: SA, points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }, { x: 10 * FT, y: 100 }, { x: 20 * FT, y: 100 }] } as Command;
    const imperial = refusalOn(m.head, shortLeg);
    expect(imperial.message).toMatch(/^Leg 2 would be 0'-3 15\/16"; the shortest straight piece is 0'-5 15\/16"/);
    expect(imperial.code).toBe("min_straight_length");
    const metric = refusalOn(withSettings(m, METRIC), shortLeg);
    expect(metric.message).toMatch(/^Leg 2 would be 100 mm; the shortest straight piece is /);
    expect(metric.code).toBe("min_straight_length");
  });

  it("shows a close miss when drawing a duct or replacing an elbow", () => {
    const m = new K15Model();
    const jog = (y: number): Extract<Command, { type: "route_run" }> => ({
      type: "route_run", idPrefix: "jog", levelId: "lvl-1", domain: "duct", system: SA,
      size: { shape: "round", diameter: 10 * IN }, elevationMm: 10 * FT,
      points: [{ x: 0, y: 0 }, { x: 6 * FT, y: 0 }, { x: 6 * FT, y }, { x: 12 * FT, y }],
    });
    expect(refusedOn(withSettings(m, METRIC), jog(149.8))).toContain("149.8 mm; the shortest straight piece is 150 mm");
    expect(refusedOn(withSettings(m, METRIC), jog(149.99))).toContain("just under 150 mm");
    // Two 15" radii need 30". Fit one smaller elbow, then try restoring the original.
    const close = jog(29.975 * IN);
    expect(refusedOn(m.head, close)).toContain(`29.975" long, but the two elbows there need 2'-6"`);
    m.ok({ ...close, fittings: { elbow_round: { family: "duct.elbow.round_smooth", params: { r_over_w: 1 } } } });
    const restore = { type: "swap_fitting", family: "duct.elbow.gored", params: { gores: "5", r_over_w: 1.5 } } as const;
    m.ok({ ...restore, fittingId: "jog-f1" });
    expect(refusedOn(m.head, { ...restore, fittingId: "jog-f2" })).toContain(`29.975" long, but the fittings at its ends need 2'-6"`);
  });

  it("two fittings that overlap on a pipe: the overlap reads in the model's units, the pipe keeps its nominal size", () => {
    const m = new K15Model();
    m.ok({ type: "route_run", idPrefix: "drain", levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: -1 * FT, slopeInPerFt: 0.25, flow: "with_points", system: SAN, points: [{ x: 30 * FT, y: 6 * FT }, { x: 2 * FT, y: 6 * FT }] });
    m.place("wc-1", WC, 10 * FT, 6 * FT, 0, "WC-1");
    m.place("wc-2", WC, 10 * FT + 6 * IN, 6 * FT, 0, "WC-2");
    m.ok({ type: "connect_into", from: [{ elementId: "wc-1", port: "waste" }], into: "drain-s1", idPrefix: "ci" } as Command);
    const second = { type: "connect_into", from: [{ elementId: "wc-2", port: "waste" }], into: "drain-s1", idPrefix: "cj" } as Command;
    const imperial = m.refused(second);
    expect(imperial).toBe(`WC-2's waste can't join the 4" PVC sanitary pipe: The Combination wye & 1/8 bend (3" PVC) and the Combination wye & 1/8 bend (3" PVC) overlap on the 4" PVC sanitary pipe by 0'-3 7/16"; move one along`);
    expect(refusedOn(withSettings(m, METRIC), second)).toMatch(/\(3" PVC\) overlap on the 4" PVC sanitary pipe by 88 mm; move one along$/);
  });
});
