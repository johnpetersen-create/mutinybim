/**
 * @jest-environment node
 *
 * #779: a sized run's quantity row (`code:<system>:<code>|<size>`) prices at
 * its code's general rate, as `priceTakeoff` prices the same run. The size
 * label is free text, so it may hold `:` or `|`, and a code may hold `|`.
 */
import { priceQuantityDeltas, type CostRate, type CostSourceDef, type QuantityDelta } from "../src";
import { PackSet } from "../src/packs";
import { gateCostByBasis } from "../src/lifecycle/freeze";

const SYSTEM = "firm:cost_codes";

const rate = (code: string, minor: number): CostRate => ({
  classification: { system: SYSTEM, code },
  unitRate: { minor, currency: "USD" },
  measure: "qto.length",
  per: "ft",
  provenance: { ownedBy: { party: "gc-acme" }, source: "test rates", date: "2026-10-01" },
});

const book = (rates: readonly CostRate[]): CostSourceDef => ({
  id: "book.gc",
  party: { kind: "gc", id: "gc-acme", label: "GC" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-10-01",
  visibility: { kind: "party_only" },
  rates: () => rates,
});

/** 40 ft, in metres as the measure rules report it. */
const row = (group: string, label = group): QuantityDelta => ({ measure: "qto.length", group, delta: 40 * 0.3048, unit: "m", label });

const sizedRow = (code: string, size: string, label?: string): QuantityDelta => ({
  ...row(`code:${SYSTEM}:${code}|${size}`, label),
  classification: { system: SYSTEM, code },
});

const price = (deltas: readonly QuantityDelta[], rates: readonly CostRate[]) =>
  priceQuantityDeltas(deltas, PackSet.create([]), "book.gc", "gc-acme", [book(rates)]);

describe("delta-price-sized-rows", () => {
  it("prices a sized row at its code's general rate, keeping the row's group and label", () => {
    const sized = sizedRow("PL-2210", '2" copper', `+40 ft of 2" copper PL-2210`);
    const priced = price([sized], [rate("PL-2210", 1_500)]);
    expect(priced.noRate).toEqual([]);
    expect(priced.total).toEqual({ minor: 60_000, currency: "USD" });
    expect(priced.lines).toHaveLength(1);
    expect(priced.lines[0]).toMatchObject({ group: sized.group, label: sized.label, per: "ft" });
    expect(priced.lines[0]?.quantity).toBeCloseTo(40, 6);
  });

  it("reads a size label holding ':' or '|'", () => {
    const priced = price(
      [sizedRow("PL-2210", 'Type L: 2" | copper'), sizedRow("PL-2210", "a|b:c")],
      [rate("PL-2210", 1_500)],
    );
    expect(priced.noRate).toEqual([]);
    expect(priced.total).toEqual({ minor: 120_000, currency: "USD" });
  });

  it("matches the full code on both legacy and classified rows when the code holds '|'", () => {
    const rates = [rate("PL|2210", 2_000), rate("PL", 99_999)];
    expect(price([row(`code:${SYSTEM}:PL|2210`)], rates).total).toEqual({ minor: 80_000, currency: "USD" });
    expect(price([sizedRow("PL|2210", '2" copper')], rates).total).toEqual({ minor: 80_000, currency: "USD" });
  });

  it("prices a row by its carried classification, so an unrated code 'A|B' never takes A's rate", () => {
    const literal: QuantityDelta = { ...row(`code:${SYSTEM}:PL|2210`), classification: { system: SYSTEM, code: "PL|2210" } };
    const priced = price([literal], [rate("PL", 1_500)]);
    expect(priced.lines).toEqual([]);
    expect(priced.noRate).toEqual([{ group: literal.group, label: literal.label }]);
  });

  it("leaves a legacy PL|2210 unpriced while an explicitly sized PL uses the PL rate", () => {
    const legacy = row(`code:${SYSTEM}:PL|2210`);
    const sized = sizedRow("PL", "2210", "40 ft of PL size 2210");
    const priced = price([legacy, sized], [rate("PL", 1_500)]);
    expect(priced.noRate).toEqual([{ group: legacy.group, label: legacy.label }]);
    expect(priced.lines.map((line) => line.label)).toEqual([sized.label]);
    expect(priced.total).toEqual({ minor: 60_000, currency: "USD" });
    expect(priced.coverage).toEqual({ status: "partial", pricedCount: 1, unpricedCount: 1 });
  });

  it("prices a gate line by its whole code, so an unrated code 'A|B' never takes A's rate", () => {
    // Gate lines are never sized: `code:<system>:PL|2210` is code `PL|2210`.
    const line = { group: `code:${SYSTEM}:PL|2210`, label: "PL|2210", measure: "qto.length", unit: "m", total: 40 * 0.3048, byBasis: { not_recorded: 40 * 0.3048 }, elementCount: 1 };
    const pricing = { sourceId: "book.gc", reader: "gc-acme", extra: [book([rate("PL", 1_500)])] };
    expect(gateCostByBasis([line], pricing, PackSet.create([]))).toEqual({});
    expect(gateCostByBasis([line], { ...pricing, extra: [book([rate("PL|2210", 1_500)])] }, PackSet.create([])).not_recorded).toMatchObject({ minor: 60_000 });
  });

  it("leaves a sized row with no rate for its code in noRate, never $0 priced", () => {
    const sized = sizedRow("PL-9999", '2" copper');
    const priced = price([sized], [rate("PL-2210", 1_500)]);
    expect(priced.lines).toEqual([]);
    expect(priced.noRate).toEqual([{ group: sized.group, label: sized.label }]);
    expect(priced.coverage).toEqual({ status: "unpriced", pricedCount: 0, unpricedCount: 1 });
  });

  it("does not match a type group to a classification rate", () => {
    const priced = price([row(`type:t-1|2" copper`)], [rate("PL-2210", 1_500)]);
    expect(priced.lines).toEqual([]);
    expect(priced.noRate).toHaveLength(1);
  });
});
