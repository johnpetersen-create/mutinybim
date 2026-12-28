/** @jest-environment node */
import { withPackSet } from "@permitzip/bim-pack";
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { isUnratedLike, ratingState } from "../src";
import { apply, door, emptyModel, level, openingsSet, wall, withElement } from "./helpers/model";

const set = openingsSet();

function doorWith(rating: unknown): { model: ModelState; el: BimElement } {
  const m = apply(set, emptyModel("openings-ratings"), [level, wall("W-1", 0), door("D-1", "W-1")]);
  const d = m.elements["D-1"] as BimElement & { values?: Record<string, unknown> };
  const el = { ...d, values: { ...(d.values ?? {}), "arch.fire_rating": rating } } as BimElement;
  return { model: withElement(m, el), el };
}

const stateOf = (rating: unknown) => {
  const { model, el } = doorWith(rating);
  return withPackSet(set, () => ratingState(model.elements, el));
};

describe("ratingState on doors", () => {
  it.each([
    ["45 min", 0.75],
    ["90 min", 1.5],
    ["20 min", 1 / 3],
    ["1 hr", 1],
    ["1-1/2 hr", 1.5],
  ])("%s is rated", (text, hours) => {
    const s = stateOf(text);
    expect(s.s).toBe("rated");
    if (s.s === "rated") expect(s.hours).toBeCloseTo(hours, 9);
  });

  it.each(["", "  "])("%j is unrated, with nothing written", (text) => {
    expect(stateOf(text)).toEqual({ s: "unrated" });
  });

  // Idea 229: a value that says "no rating" is unrated too, and the state keeps what was written.
  it.each(["NR", "n/a", "None", "non-rated", "unrated", "-", "0", "0 min", "0.0 hr"])("%j is unrated, marked as written", (text) => {
    expect(stateOf(text)).toEqual({ s: "unrated", marked: { key: "arch.fire_rating", raw: text } });
  });

  it("a door with no rating at all is unrated", () => {
    const m = apply(set, emptyModel("openings-ratings-none"), [level, wall("W-1", 0), door("D-1", "W-1")]);
    expect(withPackSet(set, () => ratingState(m.elements, m.elements["D-1"]!))).toEqual({ s: "unrated" });
  });

  it.each(["45 mn", "rated", "1-1/0 hr"])("%s doesn't read", (text) => {
    expect(stateOf(text)).toEqual({ s: "unreadable", key: "arch.fire_rating", raw: text });
  });

  it.each([["45-minute", 0.75], ["20-min", 1 / 3], ["3/4 hr", 0.75], ["20 min.", 1 / 3], ["1 1/2 hr", 1.5], ["90 mins", 1.5], ["1-hour", 1]] as const)("%s reads as written on a schedule (#1775)", (text, hours) => {
    const s = stateOf(text);
    expect(s.s).toBe("rated");
    expect((s as { hours: number }).hours).toBeCloseTo(hours, 9);
  });

  it("true doesn't read", () => {
    expect(stateOf(true)).toEqual({ s: "unreadable", key: "arch.fire_rating", raw: "true" });
  });

  it("a bare 90 reads as 90 hours: implausible", () => {
    const s = stateOf("90");
    expect(s).toEqual({ s: "implausible", key: "arch.fire_rating", raw: "90", hours: 90 });
  });
});

describe("ratingState on walls", () => {
  const model = apply(set, emptyModel("openings-ratings-walls"), [
    level,
    { type: "create_element_type", typeId: "WT-2H", name: "Wall 2 h (test)", forKinds: ["wall"], values: { "arch.fire_resistance": 2 } },
    wall("W-1", 0, { values: { "arch.fire_resistance": 1 } }),
    wall("W-2", 1, { typeId: "WT-2H" }),
    wall("W-3", 2),
  ]);

  it("reads instance and type hours", () => {
    withPackSet(set, () => {
      expect(ratingState(model.elements, model.elements["W-1"]!)).toEqual({ s: "rated", hours: 1 });
      expect(ratingState(model.elements, model.elements["W-2"]!)).toEqual({ s: "rated", hours: 2 });
      expect(ratingState(model.elements, model.elements["W-3"]!)).toEqual({ s: "unrated" });
    });
  });

  it("a wall hour number above the kind's top level is implausible", () => {
    const w = model.elements["W-1"] as BimElement & { values?: Record<string, unknown> };
    const el = { ...w, values: { ...(w.values ?? {}), "arch.fire_resistance": 45 } } as BimElement;
    const m = withElement(model, el);
    expect(withPackSet(set, () => ratingState(m.elements, el))).toEqual({ s: "implausible", key: "arch.fire_resistance", raw: "45", hours: 45 });
  });

  it("a non-finite wall number doesn't read", () => {
    const w = model.elements["W-1"] as BimElement & { values?: Record<string, unknown> };
    const el = { ...w, values: { ...(w.values ?? {}), "arch.fire_resistance": Number.POSITIVE_INFINITY } } as BimElement;
    const m = withElement(model, el);
    expect(withPackSet(set, () => ratingState(m.elements, el))).toEqual({ s: "unreadable", key: "arch.fire_resistance", raw: "Infinity" });
  });
});

describe("review fixes to the rating reader", () => {
  const withValues = (values: Record<string, unknown>) => {
    const m = apply(set, emptyModel("openings-ratings-review"), [level, wall("W-1", 0), door("D-1", "W-1")]);
    const d = m.elements["D-1"] as BimElement & { values?: Record<string, unknown> };
    const el = { ...d, values: { ...(d.values ?? {}), ...values } } as BimElement;
    return withPackSet(set, () => ratingState(withElement(m, el).elements, el));
  };

  it("a negative hour count doesn't read; it isn't unrated", () => {
    expect(withValues({ "arch.fire_resistance": -1 })).toEqual({ s: "unreadable", key: "arch.fire_resistance", raw: "-1" });
  });

  it("an implausible value names the field that supplied it, not the first field with text", () => {
    expect(withValues({ "arch.fire_resistance": "legacy", "arch.fire_rating": "90" })).toEqual({ s: "implausible", key: "arch.fire_rating", raw: "90", hours: 90 });
    expect(withValues({ "arch.fire_resistance": 90, "arch.fire_rating": "junk" })).toEqual({ s: "implausible", key: "arch.fire_resistance", raw: "90", hours: 90 });
  });
});

describe("isUnratedLike", () => {
  it.each([undefined, null, false, 0, -0, "", "NR", "0 hours"])("%j is unrated-like", (v) => expect(isUnratedLike(v)).toBe(true));
  // Review fix: a negative number is a value that doesn't read, not an "unrated" sentinel.
  it.each([true, 1, -1, -0.5, "1 hr", Number.NaN, "45-minute"])("%j is not", (v) => expect(isUnratedLike(v)).toBe(false));
});
