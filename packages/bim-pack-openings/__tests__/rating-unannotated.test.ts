/** @jest-environment node */
/**
 * Idea 229: keep "no annotation" apart from an explicit "not rated". A door marked NR and a door with no rating
 * written are both unrated, but they lead to different actions, so the state and the finding say which. And
 * the legacy vocabulary and the lint rule's severity are unchanged.
 */
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { RULE_IDS, openings, openingsShowcaseCommands, ratingState } from "../src";
import { saveTable } from "./fixtures/rating-table";
import { apply, door, emptyModel, level, openingsSet, saveSet, setValues, wall, withElement } from "./helpers/model";

const set = openingsSet();
const R = RULE_IDS;

function stateOf(rating: unknown): ReturnType<typeof ratingState> {
  const m = apply(set, emptyModel("openings-unannotated-state"), [level, wall("W-1", 0), door("D-1", "W-1")]);
  const d = m.elements["D-1"] as BimElement & { values?: Record<string, unknown> };
  const el = (rating === undefined ? d : { ...d, values: { ...(d.values ?? {}), "arch.fire_rating": rating } }) as BimElement;
  const model = withElement(m, el);
  return withPackSet(set, () => ratingState(model.elements, el));
}

/** One door D-1 in wall W-1, with a closer-and-latch set so only rating rules can speak. */
function oneDoor(wallValues: Record<string, unknown>, rating: string | number | null): ModelState {
  return apply(set, emptyModel("openings-unannotated-rule"), [
    level,
    wall("W-1", 0, { values: wallValues }),
    door("D-1", "W-1", { ...(rating === null ? {} : { "arch.fire_rating": rating }), "architecture.door_operation": "SINGLE_SWING_LEFT", "architecture.door_handing": "LH" }),
    saveSet("HW-1"),
    setValues(["D-1"], { "openings.hardware_set": "HW-1" }),
    saveTable(),
  ]);
}

const findings = (m: ModelState) => runPackLint(m, set).filter((f) => f.rule.startsWith("openings.") && f.elementIds.includes("D-1"));

describe("ratingState keeps an explicit not-rated apart from no rating written", () => {
  it.each([
    ["NR", "NR"],
    ["non-rated", "non-rated"],
    [" n/a ", "n/a"],
    ["0 min", "0 min"],
    [0, "0"],
  ])("%j is marked not rated", (value, raw) => {
    expect(stateOf(value)).toEqual({ s: "unrated", marked: { key: "arch.fire_rating", raw } });
  });

  it.each([undefined, null, false, "", "   "])("%j is unannotated", (value) => {
    expect(stateOf(value)).toEqual({ s: "unrated" });
  });
});

describe("door_rating_mismatch says which kind of unrated door it is", () => {
  it("a door with no rating written", () => {
    const [f] = findings(oneDoor({ "arch.fire_resistance": 1 }, null));
    expect(f).toMatchObject({ rule: R.doorRatingMismatch, severity: "error" });
    expect(f?.message).toBe("D-1: no fire rating written, but wall W-1 (1-hour) needs a door rated at least 36-minute (Test-only rating table).");
  });

  it("a door marked NR", () => {
    const [f] = findings(oneDoor({ "arch.fire_resistance": 1 }, "NR"));
    expect(f).toMatchObject({ rule: R.doorRatingMismatch, severity: "error" });
    expect(f?.message).toBe('D-1: marked not rated ("NR"), but wall W-1 (1-hour) needs a door rated at least 36-minute (Test-only rating table).');
  });

  it("keeps an unreadable annotation as the existing warning, not a not-rated mismatch", () => {
    const fs = findings(oneDoor({ "arch.fire_resistance": 1 }, "not rated"));
    expect(fs.map((f) => [f.rule, f.severity])).toEqual([[R.doorRatingUnreadable, "warning"]]);
  });
});

describe("the Showcase sheet shows both kinds of unrated door", () => {
  it("OP-2 is marked NR and OP-3 has no rating written, both in the 1-hour wall", () => {
    const base = apply(set, emptyModel("openings-unannotated-showcase"), [level]);
    const m = apply(set, base, openingsShowcaseCommands({ levelId: "L1", elements: base.elements }));
    const found = runPackLint(m, set);
    const mismatch = (id: string) => found.find((f) => f.rule === R.doorRatingMismatch && f.elementIds.includes(id))?.message ?? "";
    expect(mismatch("op-door-2").startsWith('OP-2: marked not rated ("NR"), but wall op-wall (1-hour) needs a door rated at least 36-minute')).toBe(true);
    expect(mismatch("op-door-3").startsWith("OP-3: no fire rating written, but wall op-wall (1-hour) needs a door rated at least 36-minute")).toBe(true);
  });
});

describe("door handover records rating evidence and the supplied reading method separately", () => {
  const doorId = "op-door-2";
  const report = (m: ModelState, readings: Parameters<typeof openings.doorRatingHandover>[1]) => withPackSet(set, () => openings.doorRatingHandover(m, readings));

  it("never guesses how an annotation was read, or substitutes zero for no annotation", () => {
    const base = apply(set, emptyModel("handover"), [level]);
    const m = apply(set, base, openingsShowcaseCommands({ levelId: "L1", elements: base.elements }));
    const before = JSON.stringify(m);
    expect(report(m, [
      { elementId: "op-door-1", readBy: "geometric" },
      { elementId: doorId, readBy: "visual" },
      { elementId: "op-door-3" },
    ])).toEqual({ doors: [
      { elementId: "op-door-1", mark: "OP-1", readBy: "geometric", status: "rated", rating: { value: 1, unit: "h" }, annotation: { from: "instance", key: "arch.fire_rating", raw: "60 min" } },
      { elementId: doorId, mark: "OP-2", readBy: "visual", status: "explicit_not_rated", rating: null, annotation: { from: "instance", key: "arch.fire_rating", raw: "NR" } },
      { elementId: "op-door-3", mark: "OP-3", readBy: "not_recorded", status: "unannotated", rating: null, annotation: null },
    ] });
    expect(JSON.stringify(m)).toBe(before);
  });

  it("identifies an inherited numeric zero and holds if the inherited type was not read", () => {
    const m = apply(set, emptyModel("handover-type"), [
      level, wall("W-1", 0), door("D-1", "W-1"),
      { type: "create_element_type", typeId: "DT-1", name: "Synthetic inherited annotation", forKinds: ["opening"], values: { "arch.fire_resistance": 0 } },
    ]);
    const typed = withElement(m, { ...m.elements["D-1"], typeId: "DT-1" } as BimElement);
    const selection = [{ elementId: "D-1", readBy: "held" }] as const;
    expect(report(typed, selection)).toMatchObject({ doors: [{ status: "explicit_not_rated", readBy: "held", rating: null, annotation: { from: "type", key: "arch.fire_resistance", raw: "0" } }] });
    const sliced = { ...typed, elements: Object.fromEntries(Object.entries(typed.elements).filter(([id]) => id !== "DT-1")) };
    expect(report(sliced, selection)).toMatchObject({ doors: [{ status: "held", rating: null, annotation: null, reason: expect.stringContaining("DT-1") }] });
  });

  it("keeps unreadable annotations held and will not produce a partial report for a missing door", () => {
    const m = oneDoor({ "arch.fire_resistance": 1 }, "90 mins");
    expect(report(m, [{ elementId: "D-1" }])).toMatchObject({ doors: [{ status: "held", rating: null, annotation: { raw: "90 mins" } }] });
    expect(report(m, [{ elementId: "D-1" }, { elementId: "MISSING" }])).toMatchObject({ refused: expect.stringContaining("MISSING") });
    expect(report(m, [{ elementId: "D-1" }, { elementId: "D-1", readBy: "visual" }])).toMatchObject({ refused: expect.stringContaining("more than once") });
  });
});
