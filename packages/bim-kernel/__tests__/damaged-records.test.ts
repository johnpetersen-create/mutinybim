/**
 * @jest-environment node
 *
 * A record that has lost a value must fail loudly, or answer as it always has.
 * It must never drop the damaged part and return a tidy, wrong answer.
 */
import { collapseHistoryRows, hitTestMarkups, pointOutlineDistance, segmentOutlineDistance, simplifyStroke, type HistoryGraphNode, type Vec2 } from "../src";
import { calloutLeaderAnchor } from "../src/annotation/callouts";
import { applyKeyedTextPatch } from "../src/annotation/text-patch";
import { pullRuleFor, type PullRules } from "../src/branches/protection";

/** What a damaged file can hold, whatever the type says. */
const damaged = <T>(json: string): T => JSON.parse(json) as T;
const far = { x: 10, y: 10 };

describe("a record that lost a value", () => {
  it("an outline without its closing corner has no distance, rather than zero", () => {
    const outline = damaged<Vec2[]>('[{"x":0,"y":0},{"x":1,"y":0},null]');
    expect(() => pointOutlineDistance(far, outline)).toThrow();
    expect(() => segmentOutlineDistance(far, { x: 20, y: 20 }, outline)).toThrow();
  });

  it("an outline with no corners at all still reads as before", () => {
    expect(pointOutlineDistance(far, [])).toBe(0);
  });

  it("a history with a missing row is refused, not cut short", () => {
    const row = '{"id":"a","lineageId":"main","revision":1,"commit":{"synthetic":true},"branchTips":[],"tags":[]}';
    expect(() => collapseHistoryRows(damaged<HistoryGraphNode[]>(`[${row},null,${row}]`), [])).toThrow();
  });

  it("a stroke, a markup list and a callout boundary are refused", () => {
    expect(() => simplifyStroke(damaged<Vec2[]>('[null,{"x":0,"y":0},{"x":5,"y":5}]'))).toThrow();
    expect(() => hitTestMarkups(damaged<Parameters<typeof hitTestMarkups>[0]>("[null]"), far)).toThrow();
    expect(() => calloutLeaderAnchor(damaged<Vec2[]>('[null,{"x":0,"y":0},{"x":5,"y":0}]'), far)).toThrow();
  });

  it("a branch named in the rules never falls back to the defaults", () => {
    const defaults = { reviewerIds: [], minimumApprovals: 0, requireChecks: false, requireResolved: false, blockDirectEdits: false };
    const rules: PullRules = { version: 1, defaults, branches: damaged<PullRules["branches"]>('{"a":null}') };
    expect(pullRuleFor(rules, "a")).toBeNull();
    expect(pullRuleFor(rules, "b")).toEqual(defaults);
    Object.assign(rules.branches, { a: undefined });
    expect(pullRuleFor(rules, "a")).toBeUndefined();
  });

  it("a keyed text patch finds an entry whose value is undefined", () => {
    const patched = applyKeyedTextPatch<string | undefined>([undefined], { replace: [{ key: "x", replace: [{ old: "A", new: "B" }] }] }, {
      label: "notes", keyLabel: "note", keyOf: () => "x", textOf: (v) => v ?? "A", withText: (_, text) => text,
    });
    expect(patched).toEqual(["B"]);
  });
});
