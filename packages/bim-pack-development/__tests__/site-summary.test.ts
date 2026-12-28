/**
 * @jest-environment node
 *
 * The one-page site summary (#2276): four blocks from reads that exist. Each
 * figure carries its source and state; a missing input reads "not set" in words,
 * an unstated source reads "unverified", amounts are withheld unless asked for,
 * and carbon is never a number. No verdict anywhere.
 */
import { layoutNote, sheetDrawingArea } from "@permitzip/bim-kernel";
import type { ProFormaReport, SiteSummaryBlock, SiteSummaryZoningRead } from "../src";
import { SITE_SUMMARY_CONTROLS, siteSummary, siteSummaryBlockLines, siteSummaryNoteCommands } from "../src";

const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });
const BASIS = { modelId: "site-summary-test", revision: 42 };

function zoning(over: Partial<SiteSummaryZoningRead> = {}): SiteSummaryZoningRead {
  return {
    parcelId: "parcel-1", parcelName: "Lot 7", zoningDistrict: "R-4",
    controlBasis: {
      parcelCount: 1, hasParcelArea: true, parkingWithinParcel: true, floorsWithinParcel: true, coverageWithinParcel: true, zoningDistrict: "R-4", maxFar: 2,
      maxImperviousPct: 70, minOpenSpacePct: 20, parkingRatioPer1000Sf: 1.2,
      setbacksChecked: true, easementsChecked: true,
      imperviousExceedsParcel: false, openSpaceAreaConflict: false,
    },
    totalGfaSqFt: 30_000, providedFar: 1.5, maxFar: 2, passFar: true,
    imperviousBreakdown: { imperviousPct: 55, maxImperviousPct: 70, passImpervious: true },
    openSpace: { openSpacePct: 25, minOpenSpacePct: 20, passOpenSpace: true },
    parking: { providedTotal: 30, requiredTotal: 36, ratioPer1000Sf: 1.2, passParking: false, providedAda: 2, providedAdaVan: 1, requiredAda: 2, requiredAdaVan: 1, passAda: true },
    setbacks: { frontFt: 20, sideFt: 5, rearFt: null, encroachments: [], passSetbacks: true },
    easements: [{}], passEasements: true,
    ...over,
  };
}

function proForma(over: Partial<ProFormaReport["total"]> = {}, warnings = 0): ProFormaReport {
  return {
    basis: BASIS, currency: "USD", columnBy: "none", columns: [],
    total: { units: 24, totalDevelopmentCost: usd(9_000_000), yieldOnCost: 0.0625, residualLandValue: usd(1_250_000), ...over } as ProFormaReport["total"],
    areas: [], sources: [{ quantity: "units", column: "all", use: "residential", source: "model", count: 24 }],
    warnings: Array.from({ length: warnings }, (_, i) => ({ code: "w", message: `warning ${i}` })) as unknown as ProFormaReport["warnings"],
    assumptions: { capRate: 0.06, vacancy: 0.05, softCostShare: 0.25, targetProfit: null },
    table: { header: [], rows: [] },
  } as ProFormaReport;
}

const block = (blocks: readonly SiteSummaryBlock[], name: SiteSummaryBlock["name"]) => blocks.find((b) => b.name === name)!;

describe("site summary blocks", () => {
  it("withholds positive controls on incomplete floor geometry, keeping verified failures and independent ADA checks", () => {
    const read = zoning();
    const s = siteSummary({ basis: BASIS, zoning: { ...read, controlBasis: { ...read.controlBasis, incompleteFloorArea: true } } });
    const rows = block(s.blocks, "zoning").rows;
    for (const key of ["far", "impervious", "openSpace", "setbacks", "easements"]) {
      expect(rows.find(r => r.key === key)).toMatchObject({ result: null, state: "unverified", value: "Incomplete building geometry" });
    }
    expect(rows.find(r => r.key === "parking")?.result).toBe("does_not_meet");
    expect(rows.find(r => r.key === "ada")?.result).toBe("meets");
    expect(block(s.blocks, "yield").rows[0]).toMatchObject({ state: "unverified", value: "Incomplete building geometry" });
  });

  it("keeps the gross area in yield without judging a parcel by offsite floors", () => {
    const read = zoning();
    const s = siteSummary({ basis: BASIS, zoning: { ...read, controlBasis: { ...read.controlBasis, floorsWithinParcel: false } } });
    const rows = block(s.blocks, "zoning").rows;
    for (const key of ["far", "impervious", "parking", "setbacks", "easements"]) {
      expect(rows.find((r) => r.key === key)?.result).toBeNull();
    }
    expect(rows.find((r) => r.key === "ada")?.result).toBe("meets");
    expect(block(s.blocks, "yield").title).toBe("Yield (whole model)");
    expect(block(s.blocks, "yield").rows[0]?.value).toBe("30,000 sf");
  });

  it("lists every control with limit, value, result and source; verified ones are computed", () => {
    const s = siteSummary({
      basis: BASIS, zoning: zoning(), proForma: proForma(), showAmounts: true,
      sources: { far: { source: "Code 4.2", verified: true }, impervious: { source: "Code 4.3", verified: true }, openSpace: { source: "Code 4.4", verified: true },
        parking: { source: "Code 6.1", verified: true }, ada: { source: "ADA 208.2", verified: true }, setbacks: { source: "Code 4.5", verified: true }, easements: { source: "Plat", verified: true } },
    });
    const z = block(s.blocks, "zoning");
    expect(z.state).toBe("computed");
    expect(z.rows.map((r) => r.key)).toEqual(["far", "impervious", "openSpace", "parking", "ada", "setbacks", "easements"]);
    expect(z.rows[0]).toEqual({ key: "far", label: "Floor area ratio", limit: "max 2.00", value: "1.50", result: "meets", source: "Code 4.2", state: "computed" });
    expect(z.rows.find((r) => r.key === "parking")).toMatchObject({ limit: "36 required", value: "30 provided", result: "does_not_meet" });
    expect(z.rows.find((r) => r.key === "setbacks")).toMatchObject({ limit: "front 20 ft, side 5 ft", value: "no footprint crosses" });
    expect(s.parcel).toEqual({ id: "parcel-1", name: "Lot 7", district: "R-4" });
    expect(block(s.blocks, "cost").rows.map((r) => r.value)).toEqual(["$9,000,000.00", "6.25%", "$1,250,000.00"]);
  });

  it("marks a control without a stated, verified source as unverified, with its figures", () => {
    const s = siteSummary({ basis: BASIS, zoning: zoning(), sources: { far: { source: "Code 4.2" } } });
    const z = block(s.blocks, "zoning");
    expect(z.state).toBe("unverified");
    expect(z.rows[0]).toMatchObject({ source: "Code 4.2", state: "unverified", value: "1.50", result: "meets" });
    expect(z.rows[1]).toMatchObject({ source: "Impervious limit stored on the parcel", state: "unverified" });
    expect(z.notes.join(" ")).toContain("Not checked against the code: Floor area ratio");
  });

  it("prints a control with no limit as not set, with no result", () => {
    const s = siteSummary({ basis: BASIS, zoning: zoning({ controlBasis: { ...zoning().controlBasis, maxFar: null } }) });
    const far = block(s.blocks, "zoning").rows[0]!;
    expect(far).toMatchObject({ limit: null, result: null, state: "not_set" });
    expect(block(s.blocks, "zoning").state).toBe("not_set");
    expect(siteSummaryBlockLines(block(s.blocks, "zoning"), 0).map((l) => l.text).join("\n")).toContain("no limit set   /   1.50   /   no result");
  });

  it("does not turn preliminary assumptions into parcel controls even with a verified source", () => {
    const input = zoning();
    const read = zoning({ controlBasis: {
      ...input.controlBasis, zoningDistrict: null, maxFar: null, maxImperviousPct: null,
      minOpenSpacePct: null, parkingRatioPer1000Sf: null, setbacksChecked: false, easementsChecked: false,
    } });
    const verified = { source: "Code 4.2", verified: true };
    const s = siteSummary({ basis: BASIS, zoning: read, sources: { far: verified, parking: verified, ada: verified, setbacks: verified } });
    const z = block(s.blocks, "zoning");
    expect(s.parcel?.district).toBe("");
    expect(z.title).toContain("district not set");
    expect(z.rows).toHaveLength(7);
    for (const r of z.rows.filter((row) => row.key !== "ada")) expect(r).toMatchObject({ state: "not_set", result: null });
    for (const r of z.rows.slice(0, 4)) expect(r.limit).toBeNull();
    expect(z.rows[4]).toMatchObject({ key: "ada", limit: "2 (1 van) required", state: "computed", result: "meets" });
    expect(z.notes.join(" ")).not.toContain("Planning for");
    expect(z.rows[5]).toMatchObject({ limit: "front 20 ft, side 5 ft", value: "Not checked" });
    expect(z.rows[6]?.value).toBe("Not checked");
  });

  it("withholds both comparisons when open space is derived from oversized impervious areas", () => {
    const read = zoning({
      controlBasis: { ...zoning().controlBasis, imperviousExceedsParcel: true, openSpaceAreaConflict: true },
      imperviousBreakdown: { imperviousPct: 100, maxImperviousPct: 70, passImpervious: false },
      openSpace: { openSpacePct: 0, minOpenSpacePct: 20, passOpenSpace: false },
    });
    const verified = { source: "Table 4", verified: true };
    const z = block(siteSummary({ basis: BASIS, zoning: read, sources: { impervious: verified, openSpace: verified } }).blocks, "zoning");
    for (const key of ["impervious", "openSpace"]) {
      expect(z.rows.find((r) => r.key === key)).toMatchObject({ result: null, state: "unverified" });
    }
  });

  it("keeps an explicit zero parking ratio and checks accessible stalls against supplied parking", () => {
    const input = zoning();
    const read = zoning({
      controlBasis: { ...input.controlBasis, parkingRatioPer1000Sf: 0 },
      parking: { ...input.parking, ratioPer1000Sf: 0, requiredTotal: 0, passParking: true },
    });
    const z = block(siteSummary({ basis: BASIS, zoning: read }).blocks, "zoning");
    expect(z.rows[3]).toMatchObject({ limit: "0 required", result: "meets" });
    expect(z.rows[4]).toMatchObject({ limit: "2 (1 van) required", result: "meets" });
  });

  it("withholds parcel comparisons and labels model totals when more than one parcel is present", () => {
    const read = zoning({ controlBasis: { ...zoning().controlBasis, parcelCount: 2 } });
    const s = siteSummary({ basis: BASIS, zoning: read, proForma: proForma(), showAmounts: true });
    expect(s.parcel?.id).toBe("parcel-1");
    expect(block(s.blocks, "zoning")).toMatchObject({ state: "not_set", rows: [] });
    expect(block(s.blocks, "zoning").notes.join(" ")).toContain("Multiple parcels");
    expect(block(s.blocks, "yield").title).toContain("whole model");
    expect(block(s.blocks, "cost").title).toContain("whole model");
  });

  it("says not set in words when there is no parcel, no floors or no pro forma", () => {
    const s = siteSummary({ basis: BASIS, zoning: zoning({ parcelId: null, totalGfaSqFt: 0 }) });
    expect(block(s.blocks, "zoning")).toMatchObject({ state: "not_set", rows: [] });
    expect(block(s.blocks, "zoning").notes[0]).toContain("No parcel");
    const y = block(s.blocks, "yield");
    expect(y.state).toBe("not_set");
    expect(y.rows.map((r) => [r.key, r.value, r.state])).toEqual([
      ["gross_area", "Not set: no floors drawn", "not_set"],
      ["units", "Not set: no pro forma given", "not_set"],
      ["stalls", "30", "computed"],
    ]);
    const c = block(s.blocks, "cost");
    expect(c.state).toBe("not_set");
    expect(c.rows.every((r) => r.state === "not_set" && !/\d/.test(r.value))).toBe(true);
    expect(s.parcel).toBeNull();
  });

  it("withholds the amounts by default and names the pro forma's warnings", () => {
    const s = siteSummary({ basis: BASIS, zoning: zoning(), proForma: proForma({}, 2) });
    const c = block(s.blocks, "cost");
    expect(c.state).toBe("withheld");
    expect(c.rows.map((r) => r.value)).toEqual(["Withheld", "Withheld", "Withheld"]);
    expect(c.notes.join(" ")).toContain("2 warnings");
    expect(JSON.stringify(c)).not.toContain("9,000,000");
  });

  it("gives no yield on cost when the cost is zero, and no units when none are drawn or assumed", () => {
    const pf = { ...proForma({ yieldOnCost: null, units: 0 }), sources: [{ quantity: "units", column: "all", use: "residential", source: "none", count: 0 }] } as ProFormaReport;
    const s = siteSummary({ basis: BASIS, zoning: zoning(), proForma: pf, showAmounts: true });
    expect(block(s.blocks, "cost").rows[1]).toMatchObject({ value: "Not set: total development cost is zero", state: "not_set" });
    expect(block(s.blocks, "yield").rows[1]).toMatchObject({ value: "Not set: no units drawn or assumed", state: "not_set" });
  });

  it("keeps a zero cost private even in the explanation for an undefined yield", () => {
    const hidden = (pf: ProFormaReport) => siteSummary({ basis: BASIS, zoning: zoning(), proForma: pf });
    const zero = hidden(proForma({ totalDevelopmentCost: usd(0), yieldOnCost: null }));
    expect(block(zero.blocks, "cost")).toEqual(block(hidden(proForma()).blocks, "cost"));
    expect(JSON.stringify(siteSummaryNoteCommands(zero, "sheet", "ss"))).not.toContain("cost is zero");
  });

  it("never prints a number for carbon, and gives no verdict", () => {
    const s = siteSummary({ basis: BASIS, zoning: zoning(), proForma: proForma(), showAmounts: true });
    const carbon = block(s.blocks, "carbon");
    expect(carbon).toMatchObject({ state: "not_estimated", rows: [{ value: "Not estimated", state: "not_estimated" }] });
    expect(/\d/.test(carbon.rows[0]!.value)).toBe(false);
    const text = siteSummaryNoteCommands(s, "sheet-1", "ss").map((c) => JSON.stringify(c)).join("\n");
    expect(text).toContain("No verdict.");
    expect(text).toContain("revision 42");
    expect(text).not.toMatch(/\b(GO|NO GO|RECOMMEND)\b/);
  });

  it("keeps wrapped titles and citations clear of the next note and the footer on the sheet", () => {
    const sources = Object.fromEntries(SITE_SUMMARY_CONTROLS.map((key) => [key, { source: "Table 4.2 ".repeat(25), verified: true }]));
    const s = siteSummary({ basis: BASIS, zoning: zoning({ parcelName: "West ".repeat(50) }), sources, proForma: proForma() });
    const notes = siteSummaryNoteCommands(s, "sheet-1", "ss").filter((c) => c.type === "create_text_note");
    expect(notes.map((n) => n.itemId)).toEqual(["ss-title", "ss-scope", "ss-zoning", "ss-yield", "ss-cost", "ss-carbon", "ss-footer"]);
    let bottom = sheetDrawingArea({}).min.y;
    for (const n of notes) {
      const measured = layoutNote(n.paragraphs, { width: n.width, height: null, size: n.textSize! });
      if (n.itemId === "ss-title" || n.itemId === "ss-zoning") expect(measured.lines.length).toBeGreaterThan(n.paragraphs.length);
      expect(n.at.y).toBeGreaterThan(bottom);
      bottom = n.at.y + measured.height;
    }
    expect(bottom).toBeLessThanOrEqual(sheetDrawingArea({}).max.y);
  });
});
