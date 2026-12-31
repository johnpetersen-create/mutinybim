/**
 * @jest-environment node
 *
 * A pad footing with no thickness is measured at 18 in. Before, nothing told
 * that quantity from a stated one, in the takeoff, a price or a change order.
 */
import { fieldProviderRegistry, priceQuantityDeltas, priceTakeoff, quantityDeltasBetween, takeoffTotals, takeoffWithContributors, type CostRate, type CostSourceDef, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { buildRowSet } from "@permitzip/bim-kernel/schedules";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { FOOTING_BUTTS_KEY } from "../src/footing-butt";
import { FOOTING_STEPS_KEY, stepsText } from "../src/footing-outline";

const T = "struct.footing_thickness_mm";
const ASSUMED = "no thickness stated, so 18 in. (457 mm) is assumed";
const SYSTEM = "firm:cost_codes";
const READER = "org-estimator";
const RATE: CostRate = { classification: { system: SYSTEM, code: "C1" }, measure: "qto.volume", per: "m3", unitRate: { minor: 10_000, currency: "USD" }, provenance: { ownedBy: { party: READER }, source: "synthetic", date: "2026-12-01" } };
const BOOK: CostSourceDef = { id: "book", party: { kind: "gc", id: READER, label: "Estimator" }, basis: "estimate", currency: "USD", effectiveDate: "2026-12-01", visibility: { kind: "party_only" }, rates: () => [RATE] };

function pads(footings: Readonly<Record<string, Readonly<Record<string, unknown>>>>) {
  const m = twoLevels("assumed-footings");
  let x = 0;
  for (const [elementId, values] of Object.entries(footings)) {
    m.ok({ type: "create_element", elementId, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad", placement: { kind: "point", position: { x, y: 0 } }, size: { widthMm: 2000, depthMm: 2000 }, values });
    x += 5000;
  }
  return m;
}
const volumeOf = (elements: Parameters<typeof takeoffTotals>[0]) => takeoffTotals(elements).filter((t) => t.measure.key === "qto.volume");
/** Every footing coded alike, without the type each was given, so one line holds them all. */
const coded = (elements: Parameters<typeof takeoffTotals>[0]) =>
  Object.fromEntries(Object.entries(elements).map(([id, el]) => [id, el.kind === "component" ? { ...el, typeId: undefined, classification: [{ system: SYSTEM, code: "C1" }] } : el])) as typeof elements;

describe("the takeoff", () => {
  it("counts the footings measured at an assumed thickness, and no other measure of them", () => {
    const { elements } = pads({ a: {}, b: { [T]: 600 }, c: {} }).head;
    const model = coded(elements);
    expect(volumeOf(model)).toMatchObject([{ elementCount: 3, assumed: [{ basis: ASSUMED, elementCount: 2 }] }]);
    expect(volumeOf(model)[0]?.value).toBeCloseTo(4 * (0.4572 * 2 + 0.6), 9);
    expect(takeoffTotals(model).filter((t) => t.measure.key !== "qto.volume" && t.assumed)).toEqual([]);
    const volume = takeoffWithContributors(model).find((t) => t.measure.key === "qto.volume");
    expect(volume?.contributors.map((c) => [c.elementId, c.assumed])).toEqual([["a", ASSUMED], ["b", undefined], ["c", ASSUMED]]);
  });

  it("drops the note once the thickness is stated, on the footing or its type", () => {
    const m = pads({ a: {} });
    expect(volumeOf(m.head.elements)[0]?.assumed).toHaveLength(1);
    m.ok({ type: "set_element_values", elementIds: ["a"], values: { [T]: 457.2 } });
    // Carried from the last revision, so the note has to come off the running total. The volume is the same.
    expect(volumeOf(m.head.elements)[0]).not.toHaveProperty("assumed");
    expect(volumeOf(m.head.elements)[0]?.value).toBeCloseTo(4 * 0.4572, 9);
    const typed = twoLevels("typed-footing");
    typed.ok({ type: "create_element_type", typeId: "t", name: "Pad", forKinds: ["component"], values: { [T]: 500 } });
    typed.ok({ type: "create_element", elementId: "p", levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad", typeId: "t", placement: { kind: "point", position: { x: 0, y: 0 } }, size: { widthMm: 2000, depthMm: 2000 } });
    expect(volumeOf(typed.head.elements)[0]).not.toHaveProperty("assumed");
  });

  it("does not call a stepped bottom assumed: its steps state every depth", () => {
    const square = (half: number) => [{ x: -half, y: -half }, { x: half, y: -half }, { x: half, y: half }, { x: -half, y: half }];
    const { elements } = pads({ a: { [FOOTING_STEPS_KEY]: stepsText([{ thicknessMm: 300, outlines: [square(1000)] }, { thicknessMm: 500, outlines: [square(500)] }]) } }).head;
    expect(volumeOf(elements)[0]?.value).toBeCloseTo(4 * 0.3 + 1 * 0.2, 9);
    expect(volumeOf(elements)[0]).not.toHaveProperty("assumed");
  });

  it("says a strip's volume rests on the pad it stops at", () => {
    const m = pads({ pad: {} });
    m.ok({ type: "create_element", elementId: "strip", levelId: "L1", kind: "component", category: "footing", classId: "struct.footing", placement: { kind: "point", position: { x: 2000, y: 0 } }, size: { widthMm: 4000, depthMm: 600 }, values: { [T]: 600, [FOOTING_BUTTS_KEY]: JSON.stringify({ pads: ["pad"], tolMm: 10 }) } });
    const strip = () => takeoffWithContributors(m.head.elements).flatMap((t) => (t.measure.key === "qto.volume" ? t.contributors : [])).find((c) => c.elementId === "strip");
    expect(strip()?.assumed).toBe("it stops at a pad with no thickness stated, so 18 in. (457 mm) is assumed for the pad");
    m.ok({ type: "set_element_values", elementIds: ["pad"], values: { [T]: 600 } });
    expect(strip()).not.toHaveProperty("assumed");
  });

  it("says so in a schedule's Measured from column, for that footing only", () => {
    const { head: model } = pads({ a: {}, b: { [T]: 600 } });
    const schedule: ScheduleDefinitionV2 = {
      name: "FOOTINGS",
      source: { kind: "classes", classes: ["struct.footing_pad"], includeSubclasses: true },
      columns: [{ id: "qto.measured_from", kind: "field", path: "qto.measured_from", heading: "MEASURED FROM" }],
      filters: [], sort: [], groups: [], grandTotals: false, itemize: true, presentation: { kind: "list" }, display: { textSizeMm: 2.3, emptyText: "NONE" },
    };
    const rows = buildRowSet(model, schedule, { viewId: "footings", revision: model.revision, registry: fieldProviderRegistry() });
    const words = rows.values.get("qto.measured_from")?.values ?? [];
    expect(rows.elementIds.map((id, i) => [id, String(words[i]).includes(`(${ASSUMED})`)])).toEqual([["a", true], ["b", false]]);
  });
});

describe("what is priced from it", () => {
  it("names the footings and what was assumed, and keeps them in the total", () => {
    const { head: model } = pads({ a: {}, b: { [T]: 600 }, c: {} });
    const p = priceTakeoff({ ...model, elements: coded(model.elements) }, "book", READER, { sources: [BOOK] });
    expect(p.coverage.status).toBe("complete");
    expect(p.total.minor).toBe(Math.round(4 * (0.4572 * 2 + 0.6) * 10_000));
    expect(p.lines.map((l) => l.quantityFrom.assumed)).toEqual([[{ basis: ASSUMED, elementCount: 2 }]]);
    expect(p.assumed).toMatchObject([{ system: SYSTEM, code: "C1", classId: "struct.footing_pad", measure: "qto.volume", basis: ASSUMED, elementIds: ["a", "c"] }]);
    expect(p.assumed?.[0]?.message).toMatch(new RegExp(`^C1: the volume of 2 elements \\(.+\\) isn't fully known: ${ASSUMED.replace(/[().]/g, "\\$&")}$`));
  });

  it("adds nothing when every thickness is stated", () => {
    const { head: model } = pads({ b: { [T]: 600 } });
    const p = priceTakeoff({ ...model, elements: coded(model.elements) }, "book", READER, { sources: [BOOK] });
    expect(p).not.toHaveProperty("assumed");
    expect(p.lines[0]?.quantityFrom).not.toHaveProperty("assumed");
  });

  it("says so on a change order's line, and not on the rows it signs", () => {
    const elements = coded(pads({ a: {}, b: { [T]: 600 } }).head.elements);
    const without = Object.fromEntries(Object.entries(elements).filter(([id]) => id !== "a" && id !== "b"));
    const rows = quantityDeltasBetween(without, elements, ["a", "b"], { system: SYSTEM, all: true, explain: true });
    const priced = priceQuantityDeltas(rows, activePackSet(), "book", READER, [BOOK]);
    expect(priced.lines.map((l) => [l.measure, l.assumed])).toEqual([["qto.volume", [{ basis: ASSUMED, elementCount: 1 }]]]);
    expect(quantityDeltasBetween(without, elements, ["a", "b"], { system: SYSTEM, all: true }).some((r) => r.assumed)).toBe(false);
  });
});
