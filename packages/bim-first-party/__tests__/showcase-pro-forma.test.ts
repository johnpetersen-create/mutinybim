/**
 * @jest-environment node
 *
 * Sheet G-908: a schematic development pro forma worked from a two-building
 * massing in the Showcase (cost.proForma's pure read) and a third building that
 * was there before the job, with placeholder
 * assumptions that never reach the model. Figures worked by hand from the
 * drawn floors: the wrap rings a 120 x 60 ft garage core with a 180 x 120 ft
 * plate (14,400 SF of apartments a level), the liner is a 90 x 30 ft bar.
 */
import { storedViewportOverhangs } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { PRO_FORMA_EXISTING, PRO_FORMA_GROUP, PRO_FORMA_STAGES, showcaseProForma } from "../src/seed/showcase-pro-forma";

describe("Showcase G-908: schematic development pro forma", () => {
  const model = createShowcaseDemoModel();
  const report = showcaseProForma(model);

  it("prints the pro forma beside the massing it reads, in a group hidden elsewhere", () => {
    expect(model.elements["sheet-g908-pro-forma"]).toMatchObject({ kind: "sheet", number: "G-908" });
    expect(model.elements[PRO_FORMA_GROUP]).toMatchObject({ entry: { defaultVisibility: "hide" } });
    expect(storedViewportOverhangs(model, ["vp-g908-pro-forma-massing"])).toEqual([]);
    const note = JSON.stringify(model.elements["note-g908-pro-forma"]);
    expect(note).toContain("SCHEMATIC PRO FORMA BY STAGE (USD) — PLACEHOLDER ASSUMPTIONS");
    expect(note).toContain("Not for underwriting.");
    expect(note).toContain("Line item | PF-1 Wrap and garage | PF-2 Liner and garage | Unstaged | Total");
    // The existing building's 2 units: 2 × $2,600 × 12 = $62,400, less 5% vacancy and 35% opex: $38,532.
    expect(note).toContain("Net operating income | $667,056.00 | $134,550.00 | $38,532.00 | $840,138.00");
    expect(note).toContain("Existing GSF, no hard cost (SF) | 0 | 0 | 2,250 | 2,250");
    expect(note).toContain("Hard cost | $7,088,000.00 | $1,659,000.00 | $0.00 | $8,747,000.00");
    expect(note).toContain("WARNING: 1 floor was there before the job");
    // That $38,532 is $3,211 a month, over the 24 months the other two are built.
    expect(note).toContain("built 2027-01 to 2028-12: the existing building brings in $77,064.00 of net operating income over those 24 months.");
    expect(note).toMatch(/WARNING: No timing\.existingIncomeShare given.*\$3,211\.00 a month/);
    expect(note).toContain("WARNING: PF-1 Wrap and garage, Structured parking: the model counts 80 stalls, the input says 76.");
  });

  it("reads only the massing, one column per construction stage and one for what is already there, and says where each count came from", () => {
    expect(report.columns.map((c) => c.key)).toEqual([...PRO_FORMA_STAGES, PRO_FORMA_EXISTING]);
    const sf = (m2: number) => Math.round(m2 / (0.3048 * 0.3048));
    const [p1, p2] = report.columns;
    // Phase 1: 2 × 14,400 SF residential, 2 × 7,200 SF garage. Phase 2: 2 × 2,700 SF residential, 5,400 SF garage.
    expect(p1!.byUse.map((l) => [l.use, sf(l.gsf.value)])).toEqual([["parking_garage", 14_400], ["residential", 28_800]]);
    expect(p2!.byUse.map((l) => [l.use, sf(l.gsf.value)])).toEqual([["parking_garage", 5_400], ["residential", 5_400]]);
    expect([p1!.units, p1!.stalls, p2!.units, p2!.stalls]).toEqual([32, 80, 6, 30]);
    expect(report.sources.filter((s) => s.quantity === "stalls").map((s) => [s.column, s.source])).toEqual([[PRO_FORMA_STAGES[0], "model"], [PRO_FORMA_STAGES[1], "input"]]);
    // Phase 1 hard cost: 28,800 SF × $185 + 80 stalls × $22,000 = $7,088,000.
    // Rent 32 × $2,600 × 12 + 80 × $90 × 12 = $1,084,800; less 5% and 10% vacancy ($58,560) and 35% opex: NOI $667,056.
    expect(p1!.hardCost).toEqual({ minor: 708_800_000, currency: "USD" });
    expect(p1!.noi).toEqual({ minor: 66_705_600, currency: "USD" });
  });

  it("keeps the money in the reader's process: the massing holds uses, buildings and stall counts only", () => {
    const floors = Object.values(model.elements).filter((el) => el.id.startsWith("g908-"));
    expect(floors).toHaveLength(8);
    expect(JSON.stringify(floors)).not.toMatch(/minor|USD|capRate|rent/);
  });
});
