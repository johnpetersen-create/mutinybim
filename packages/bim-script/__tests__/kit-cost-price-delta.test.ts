import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { cost, defineScript, runScript, sliceModel, type CostSourceDef, type PricedDelta, type QuantityDelta, type ScriptContext } from "../src";

// A change order's shared quantity lines (the Showcase's PCO-001): quantities only, never a rate.
const PCO_001: QuantityDelta[] = [
  { group: "code:firm:csi_2018:26 25 00", measure: "qto.length", unit: "ft", delta: 184, label: "+184 ft of 26 25 00" },
  { group: "code:firm:csi_2018:23 64 26", measure: "qto.count", unit: "ea", delta: 2, label: "+2 ea of 23 64 26" },
  { group: "code:firm:csi_2018:23 21 13", measure: "qto.length", unit: "ft", delta: 140, label: "+140 ft of 23 21 13" },
];

const rate = (code: string, measure: string, per: string, minor: number) => ({
  classification: { system: "firm:csi_2018", code },
  unitRate: { minor, currency: "USD" },
  measure,
  per,
  provenance: { ownedBy: { party: "owner-1" }, source: "Owner CSI Book", date: "2026-12-01" },
});
const ownerBook: CostSourceDef = {
  id: "owner-csi",
  party: { kind: "owner", id: "owner-1", label: "Campus Owner" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-12-01",
  visibility: { kind: "party_only" },
  rates: () => [rate("26 25 00", "qto.length", "ft", 42_000), rate("23 64 26", "qto.count", "ea", 6_800_000)],
};

async function run(body: (ctx: ScriptContext) => unknown) {
  const model = createShowcaseDemoModel("kit-cost-price-delta");
  const script = defineScript({ kind: "layout", reads: {}, parameters: {}, run: (ctx) => void ctx.report("out", body(ctx) as never) });
  return runScript(script, { slice: sliceModel(model, {}), values: {}, scriptHash: "kit-cost-price-delta" });
}

describe("cost.priceDelta from a script", () => {
  it("prices a change order's quantity lines with a private book, and names the line it can't price", async () => {
    const output = await run((ctx) => cost.priceDelta(ctx, PCO_001, "owner-csi", "owner-1", { sources: [ownerBook] }));
    const priced = output.report?.[0]?.value as Pick<PricedDelta, "total" | "coverage"> & { lines: Array<{ group: string }>; noRate: Array<{ label: string }> };
    // 184 ft × $420 + 2 ea × $68,000
    expect(priced.total).toEqual({ minor: 21_328_000, currency: "USD" });
    expect(priced.lines.map((l) => l.group)).toEqual(["code:firm:csi_2018:26 25 00", "code:firm:csi_2018:23 64 26"]);
    expect(priced.noRate.map((l) => l.label)).toEqual(["+140 ft of 23 21 13"]);
    expect(priced.coverage).toEqual({ status: "partial", pricedCount: 2, unpricedCount: 1 });
  });

  it("refuses a book the reader can't read, in the kit's words", async () => {
    await expect(run((ctx) => cost.priceDelta(ctx, PCO_001, "owner-csi", "someone-else", { sources: [ownerBook] }))).rejects.toThrow(/no price list "owner-csi" you can read/);
  });

  it("says ctx comes first when called the old way, with deltas first", async () => {
    await expect(run(() => (cost.priceDelta as unknown as (...a: unknown[]) => unknown)(PCO_001, undefined, "owner-csi", "owner-1", [ownerBook]))).rejects.toThrow(/^cost\.priceDelta\(ctx, deltas, sourceId, reader, options\): the first argument must be the script context \(ctx\)/);
  });
});
