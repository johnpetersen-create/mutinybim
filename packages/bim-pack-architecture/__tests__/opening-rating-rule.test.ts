/**
 * @jest-environment node
 *
 * architecture.opening_rating_below_wall (#2324): a door or window rated
 * below the wall it sits in, kind by kind, read through the rating registry
 * (`elementRatings`, what `building.ratings` reads). Sound and smoke had no
 * check; fire is left to the Openings add-on's rating table, since a code
 * lets a door in a rated wall be rated lower.
 *
 * Fails before the change: no rule flagged an STC 30 door in an STC 50 wall.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LintEngine, readLintConfig } from "@permitzip/bim-lint";
import type { ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { contribute, definePack, PackSet, PACK_CONTRACT_VERSION, withPackSet } from "@permitzip/bim-kernel/packs";
import { RATING_KIND_POINT, type RatingKindRow } from "@permitzip/bim-kernel/rated-routes";
import { OPENING_RATING_RULE, openingRatingRule, openingRatingShortfalls } from "../src/opening-rating-rule";

beforeAll(() => installFirstPartyAddOns());

const check = (model: ModelState) => {
  const engine = new LintEngine();
  engine.build(model);
  return engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: [OPENING_RATING_RULE] });
};

function partition() {
  const m = twoLevels();
  m.ok({ type: "create_element_type", typeId: "stc50", name: "Partition STC 50, 1 hr, smoke", forKinds: ["wall"],
    values: { "architecture.acoustic_rating": "STC 50", "arch.fire_resistance": 1, "architecture.smoke_barrier": true } });
  m.ok({ type: "create_element_type", typeId: "door-stc30", name: "Door STC 30", forKinds: ["opening"], values: { "architecture.acoustic_rating": "STC 30" } });
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", typeId: "stc50", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 12000, y: 0 } } });
  return m;
}

describe("door or window rated below its wall", () => {
  it("flags a door whose type is STC 30 and not a smoke barrier in an STC 50 smoke wall, naming both kinds and both elements", () => {
    const m = partition();
    m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", hostId: "w", s: 1500, side: 1, size: { widthMm: 900 }, typeId: "door-stc30" });
    const findings = check(m.head);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ rule: OPENING_RATING_RULE, severity: "warning", elementIds: ["d1", "w"] });
    expect(findings[0]!.message).toContain("Sound transmission class: STC 30, wall STC 50");
    expect(findings[0]!.message).toContain("Smoke barrier: not rated, wall Smoke barrier");
    // Both kinds and the fix fit in one finding, unclipped.
    expect(findings[0]!.message).toMatch(/Rate the door or its type to match\.$/);
    // Fire is the rating table's to judge (Openings add-on), never this rule's.
    expect(findings[0]!.message).not.toContain("Fire resistance");
  });

  it("passes a door that matches or beats the wall in every kind it compares", () => {
    const m = partition();
    m.ok({ type: "create_hosted", elementId: "d2", kind: "opening", openingType: "door", hostId: "w", s: 4000, side: 1, size: { widthMm: 900 },
      values: { "architecture.acoustic_rating": "STC 52", "architecture.smoke_barrier": true } });
    expect(check(m.head)).toEqual([]);
  });

  it("does not ask a window for a smoke barrier value it cannot carry, but still compares its sound class", () => {
    const m = partition();
    m.ok({ type: "create_hosted", elementId: "win-ok", kind: "opening", openingType: "window", hostId: "w", s: 7000, side: 1, size: { widthMm: 1200 },
      values: { "architecture.acoustic_rating": "STC 50" } });
    m.ok({ type: "create_hosted", elementId: "win-low", kind: "opening", openingType: "window", hostId: "w", s: 10000, side: 1, size: { widthMm: 1200 },
      values: { "architecture.acoustic_rating": "STC 35" } });
    const findings = check(m.head);
    expect(findings.map((f) => f.elementIds)).toEqual([["w", "win-low"]]);
    expect(findings[0]!.message).toMatch(/^Window .* Sound transmission class: STC 35, wall STC 50\. Rate the window/);
    expect(findings[0]!.message).not.toContain("Smoke barrier");
  });

  it("says nothing in an unrated wall", () => {
    const m = twoLevels();
    m.ok({ type: "create_element", elementId: "plain", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
    m.ok({ type: "create_hosted", elementId: "d3", kind: "opening", openingType: "door", hostId: "plain", s: 1500, side: 1, size: { widthMm: 900 } });
    expect(check(m.head)).toEqual([]);
  });
});

it("compares a derived rating with no parameter keys, leaving durations to the rating table", () => {
  const m = partition();
  m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", hostId: "w", s: 1500, side: 1, size: { widthMm: 900 } });
  const derived = (id: string, unit: string): RatingKindRow => ({
    id, label: "Derived rating", unit, parameterKeys: [],
    read: (el) => el.kind === "wall" ? 50 : el.kind === "opening" ? 30 : null,
  });
  const set = PackSet.create([definePack({ id: "zzr", name: "Derived ratings", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
    contribute(RATING_KIND_POINT, [derived("zzr.sound", "dB"), derived("zzr.time", "minutes")]),
  ])]);
  const { elements } = m.head;
  const short = withPackSet(set, () => openingRatingShortfalls(elements, elements.d1!, elements.w!));
  expect(short.filter(({ wall }) => wall.kind.startsWith("zzr."))).toMatchObject([{ wall: { kind: "zzr.sound", value: 50 }, opening: { value: 30 } }]);
});

it("uses instance ratings over the type and withholds comparisons for unread types", () => {
  const m = partition();
  m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", hostId: "w", s: 1500, side: 1,
    size: { widthMm: 900 }, typeId: "door-stc30", values: { "architecture.acoustic_rating": "STC 55", "architecture.smoke_barrier": true } });
  expect(check(m.head)).toEqual([]);
  m.ok({ type: "set_element_values", elementIds: ["d1"], values: { "architecture.acoustic_rating": "STC 20" } });
  expect(check(m.head)[0]?.message).toContain("STC 20, wall STC 50");
  for (const missing of ["door-stc30", "stc50"]) {
    const elements = { ...m.head.elements };
    delete elements[missing];
    expect(openingRatingShortfalls(elements, elements.d1!, elements.w!)).toEqual([]);
    expect(openingRatingRule.partialReadIssue?.({ ...m.head, elements }, elements.d1!, { holdsAll: () => false })).toContain(missing);
  }
});
