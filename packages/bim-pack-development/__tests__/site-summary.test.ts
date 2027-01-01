/**
 * @jest-environment node
 *
 * The one-page site summary (#2276): four blocks from reads that exist. Each
 * figure carries its source and state; a missing input reads "not set" in words,
 * an unstated source reads "unverified", amounts are withheld unless asked for,
 * and carbon is never a number. No verdict anywhere.
 */
import { DEFAULT_SETTINGS, executeCommand, layoutNote, sheetDrawingArea, withUpgradePolicy, type Command, type DrawingItem, type ModelState, type Revision } from "@permitzip/bim-kernel";
import type { ProFormaReport, SiteSummaryBlock, SiteSummaryCarbonRead, SiteSummaryOptionsRead, SiteSummaryRiskRead, SiteSummaryZoningRead } from "../src";
import { SITE_SUMMARY_CONTROLS, evaluateSiteSummaryCarbon, siteSummary, siteSummaryBlockLines, siteSummaryNoteCommands, siteSummaryRefreshCommands } from "../src";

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

  it("formats zoning, yield, cost intensity, carbon and options in metric units", () => {
    const carbon: SiteSummaryCarbonRead = {
      source: "Project EPD Schedule",
      version: "2026-Q1",
      verified: true,
      totalKgCO2e: 418_050,
      factoredLineCount: 4,
      totalLineCount: 4,
      factoredAreaM2: 3_000,
      totalAreaM2: 3_000,
    };
    const options: SiteSummaryOptionsRead = {
      basis: { modelId: BASIS.modelId, revision: BASIS.revision, overlayDigests: { opt_a: "sha384:aaa", opt_b: "sha384:bbb" } },
      baseline: {
        option: "baseline", label: "Baseline", changedIds: [], skippedIds: [],
        energy: { siteEuiKbtuPerFt2Yr: 45.2, siteEuiKwhPerM2Yr: 142.6, annualSiteKwh: 120_000, peakCoolingW: 48_000, source: "analytical_estimate" },
        cost: { sourceId: "owner-book", currency: "USD", totalMinor: 900_000_000, deltaMinor: 0, unpriced: [] },
        notCompared: [],
      },
      rows: [
        {
          option: "opt_a", label: "Option A", changedIds: ["w-1", "w-2"], skippedIds: [],
          energy: { siteEuiKbtuPerFt2Yr: 39.8, siteEuiKwhPerM2Yr: 125.5, annualSiteKwh: 105_000, peakCoolingW: 42_500, source: "analytical_estimate" },
          quantities: [{ label: "Wall insulation +50 mm" }],
          cost: { sourceId: "owner-book", currency: "USD", totalMinor: 915_000_000, deltaMinor: 15_000_000, unpriced: [] },
          notCompared: [],
        },
        {
          option: "opt_b", label: "Option B", changedIds: ["win-1"], skippedIds: [],
          energy: { siteEuiKbtuPerFt2Yr: 36.1, siteEuiKwhPerM2Yr: 113.9, annualSiteKwh: 96_000, peakCoolingW: 38_000, source: "analytical_estimate" },
          quantities: [],
          cost: { sourceId: "owner-book", currency: "USD", totalMinor: 932_000_000, deltaMinor: 32_000_000, unpriced: [] },
          notCompared: [],
        },
      ],
      warnings: [],
    };
    const s = siteSummary({ basis: BASIS, zoning: zoning(), proForma: proForma(), showAmounts: true, carbon, options, units: "metric" });
    expect(s.units).toBe("metric");
    expect(block(s.blocks, "zoning").rows.find((r) => r.key === "setbacks")?.limit).toBe("front 6.1 m, side 1.5 m");
    expect(block(s.blocks, "yield").rows[0]?.value).toBe("2,787 m²");
    expect(block(s.blocks, "cost").notes.join(" ")).toContain("/m²");
    const c = block(s.blocks, "carbon");
    expect(c.state).toBe("computed");
    expect(c.rows.map((r) => [r.key, r.value, r.state])).toEqual([
      ["a1_a3", "418.1 tCO2e", "computed"],
      ["a1_a3_intensity", "150.0 kgCO2e/m²", "computed"],
      ["a1_a3_coverage", "100.0% of layer area (0.0% unfactored; 4 of 4 layer groups)", "computed"],
    ]);
    const o = block(s.blocks, "options");
    expect(o.columns).toEqual(["Baseline", "Option A", "Option B"]);
    expect(o.rows[0]).toMatchObject({ label: "Site EUI (kWh/m²/yr)", values: ["142.6", "125.5", "113.9"], state: "computed" });
    expect(o.rows.find((r) => r.key === "first_cost")?.values).toEqual([
      "$9,000,000.00",
      "$9,150,000.00 (+$150,000.00)",
      "$9,320,000.00 (+$320,000.00)",
    ]);
    const lines = siteSummaryBlockLines(o, 4).map((l) => l.text).join("\n");
    expect(lines).toContain("METRIC   /   BASELINE   /   OPTION A   /   OPTION B   /   SOURCE   /   STATE");
    expect(lines).not.toMatch(/\b(WINNER|RECOMMEND|SCORE|GO|NO GO)\b/);
  });

  it("never prints zero when carbon has zero factored layers, and marks partial or unverified carbon unverified", () => {
    const emptyCarbon: SiteSummaryCarbonRead = {
      source: "Empty EPD table", totalKgCO2e: 0, factoredLineCount: 0, totalLineCount: 3, factoredAreaM2: 0, totalAreaM2: 200, unfactoredMaterials: ["Concrete"],
    };
    const emptySummary = siteSummary({ basis: BASIS, zoning: zoning(), carbon: emptyCarbon });
    const emptyBlock = block(emptySummary.blocks, "carbon");
    expect(emptyBlock.state).toBe("not_estimated");
    expect(emptyBlock.rows).toHaveLength(1);
    expect(emptyBlock.rows[0]).toMatchObject({ value: "Not estimated", state: "not_estimated" });
    expect(/\d/.test(emptyBlock.rows[0]!.value)).toBe(false);

    const partialCarbon: SiteSummaryCarbonRead = {
      source: "Draft EPD table", version: "0.1", verified: true, totalKgCO2e: 150_000,
      factoredLineCount: 2, totalLineCount: 3, factoredAreaM2: 750, totalAreaM2: 1000, unfactoredMaterials: ["Gypsum board"],
    };
    const partialSummary = siteSummary({ basis: BASIS, zoning: zoning(), carbon: partialCarbon });
    const partialBlock = block(partialSummary.blocks, "carbon");
    expect(partialBlock.state).toBe("unverified");
    expect(partialBlock.rows[0]).toMatchObject({ value: "150.0 tCO2e", state: "unverified" });
    expect(partialBlock.rows[1]).toMatchObject({ value: "5.0 kgCO2e/ft²", state: "unverified" });
    expect(partialBlock.rows[2]?.value).toContain("75.0% of layer area (25.0% unfactored");
    expect(partialBlock.notes.join(" ")).toContain("never counted as zero");
  });

  it("withholds option first-cost amounts when showAmounts is false", () => {
    const options: SiteSummaryOptionsRead = {
      basis: { modelId: BASIS.modelId, revision: BASIS.revision, overlayDigests: { opt_a: "sha384:aaa" } },
      baseline: {
        option: "baseline", label: "Baseline", changedIds: [], skippedIds: [],
        cost: { sourceId: "private-book", currency: "USD", totalMinor: 500_000_000, deltaMinor: 0, unpriced: [] },
        notCompared: [],
      },
      rows: [{
        option: "opt_a", label: "Option A", changedIds: ["w-1"], skippedIds: [],
        cost: { sourceId: "private-book", currency: "USD", totalMinor: 545_000_000, deltaMinor: 45_000_000, unpriced: [] },
        notCompared: [],
      }],
      warnings: [],
    };
    const s = siteSummary({ basis: BASIS, zoning: zoning(), options, showAmounts: false });
    const costRow = block(s.blocks, "options").rows.find((r) => r.key === "first_cost");
    expect(costRow).toMatchObject({ state: "withheld", values: ["Withheld", "Withheld"] });
    expect(JSON.stringify(block(s.blocks, "options"))).not.toContain("5,000,000");
    expect(JSON.stringify(block(s.blocks, "options"))).not.toContain("5,450,000");
  });

  it("evaluates A1–A3 embodied carbon from model layerTakeoff and excludes missing densities or unfactored layers", () => {
    let model: ModelState = { modelId: "carbon-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const apply = (cmd: Command) => {
      const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
      if (!res.ok) throw new Error(res.error.message);
      model = res.model;
    };
    apply({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    apply({ type: "save_catalog_entry", entry: { type: "material", id: "project.concrete", name: "Cast Concrete", category: "concrete", color: "#999999", densityKgPerM3: 2400 } });
    apply({ type: "save_catalog_entry", entry: { type: "material", id: "project.gypsum", name: "Gypsum", category: "finish", color: "#eeeeee" } });
    apply({
      type: "save_catalog_entry",
      entry: {
        type: "material_layer_set",
        id: "project.wall_set",
        name: "Wall Assembly",
        layers: [
          { materialId: "project.concrete", thicknessMm: 200, function: "structure" },
          { materialId: "project.gypsum", thicknessMm: 16, function: "finish" },
        ],
      },
    });
    apply({
      type: "create_element",
      elementId: "w-1",
      kind: "wall",
      levelId: "L1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 10000, y: 0 } },
      size: { heightMm: 3000, thicknessMm: 216 },
      values: { "material.layer_set": "project.wall_set" },
    });
    // Wall area = 10 m * 3 m = 30 m²; concrete volume = 30 * 0.2 = 6 m³; mass = 6 * 2400 = 14,400 kg.
    // At 0.15 kgCO2e/kg → 2,160 kgCO2e. Gypsum has no density so kg-factor excludes it (never counts as 0).
    const read = evaluateSiteSummaryCarbon(model, {
      source: "Test EPD table",
      factors: {
        "project.concrete": { kgCO2ePerUnit: 0.15, declaredUnit: "kg" },
        "project.gypsum": { kgCO2ePerUnit: 0.2, declaredUnit: "kg" },
      },
    });
    expect(read.totalKgCO2e).toBeCloseTo(2160, 4);
    expect(read.factoredLineCount).toBe(1);
    expect(read.totalLineCount).toBe(2);
    expect(read.unfactoredMaterials).toContain("Gypsum (no density)");
  });

  it("leaves what was there before the job, and what a phase demolishes, out of the carbon", () => {
    let model: ModelState = { modelId: "existing-carbon", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const run = (c: Record<string, unknown>) => {
      const r = withUpgradePolicy(() => true, () => executeCommand(model, c as unknown as Command));
      if (!r.ok) throw new Error(r.error.message);
      model = r.model;
    };
    run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    run({ type: "save_catalog_entry", entry: { type: "material", id: "project.conc", name: "Concrete", color: "#999999", densityKgPerM3: 2400 } });
    run({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.ls", name: "Slab", layers: [{ materialId: "project.conc", thicknessMm: 200, function: "structure" }] } });
    const slab = (id: string, x: number, values: Record<string, unknown>) => run({ type: "create_element", elementId: id, kind: "slab", levelId: "L1", placement: { kind: "area", outline: [{ x, y: 0 }, { x: x + 10_000, y: 0 }, { x: x + 10_000, y: 10_000 }, { x, y: 10_000 }] }, size: { thicknessMm: 200 }, values });
    for (const [id, x] of [["new", 0], ["stays", 20_000], ["goes", 40_000]] as const) slab(id, x, { "material.layer_set": "project.ls" });
    slab("old-unlayered", 60_000, {});
    const read = () => evaluateSiteSummaryCarbon(model, { source: "Test EPD table", verified: true, factors: { "project.conc": { kgCO2ePerUnit: 0.15, declaredUnit: "kg" } } });
    const carbon = (r: SiteSummaryCarbonRead) => block(siteSummary({ basis: BASIS, zoning: zoning(), carbon: r }).blocks, "carbon");
    // Each slab: 100 m2 x 0.2 m x 2,400 kg/m3 x 0.15 = 7,200 kgCO2e.
    expect(read().totalKgCO2e).toBeCloseTo(21_600, 6);
    expect(read()).toMatchObject({ notMeasuredElementCount: 1 });
    expect(read()).not.toHaveProperty("existingElementCount");
    run({ type: "set_element_phases", ids: ["stays", "goes", "old-unlayered"], phaseCreated: "phase-existing" });
    run({ type: "set_element_phases", ids: ["goes"], phaseDemolished: "phase-new" });
    const r = read();
    expect(r.totalKgCO2e).toBeCloseTo(7_200, 6);
    expect(r).toMatchObject({ totalAreaM2: 100, notMeasuredElementCount: 0, existingElementCount: 2 });
    expect(carbon(r)).toMatchObject({ state: "computed", notes: expect.arrayContaining(["2 layered elements were there before the job and add no carbon. Intensity is over all the gross floor area, existing included."]) });
    // All of it there before: said in words, not as zero.
    run({ type: "set_element_phases", ids: ["new"], phaseCreated: "phase-existing" });
    const none = carbon(read());
    expect(none).toMatchObject({ state: "not_estimated", rows: [{ value: "Not estimated" }] });
    expect(none.notes[0]).toMatch(/^The job builds no layered wall, slab or roof: 3 layered elements were there before the job and add no carbon\./);
  });

  it("refreshes summary notes in place, preserves unrelated user notes, and avoids deleted id tombstones", () => {
    const initial = siteSummary({ basis: BASIS, zoning: zoning(), proForma: proForma() });
    const created = siteSummaryNoteCommands(initial, "sheet-g011", "g011");
    const existingNotes: DrawingItem[] = created
      .filter((c): c is Extract<typeof c, { type: "create_text_note" }> => c.type === "create_text_note")
      .map((c) => ({
        id: c.itemId as DrawingItem["id"],
        kind: "drawing_item",
        ownerId: "sheet-g011" as DrawingItem["ownerId"],
        shape: "text",
        points: [c.at],
        textSize: c.textSize,
        note: { space: "paper", box: { width: c.width, height: null, rotation: 0 }, paragraphs: c.paragraphs, lineSpacing: 1 },
        version: 0,
        authoredRev: {},
      }));
    const userNote: DrawingItem = {
      id: "user-callout" as DrawingItem["id"],
      kind: "drawing_item",
      ownerId: "sheet-g011" as DrawingItem["ownerId"],
      shape: "text",
      points: [{ x: 600, y: 500 }],
      textSize: 3.5,
      note: { space: "paper", box: { width: 100, height: null, rotation: 0 }, paragraphs: [{ runs: [{ text: "Owner review note" }] }], lineSpacing: 1 },
      version: 0,
      authoredRev: {},
    };
    const updated = siteSummary({
      basis: { modelId: BASIS.modelId, revision: 43 },
      zoning: zoning(),
      proForma: proForma(),
      units: "metric",
      options: {
        basis: { modelId: BASIS.modelId, revision: 43, overlayDigests: { opt_a: "sha384:aaa" } },
        baseline: { option: "baseline", label: "Baseline", changedIds: [], skippedIds: [], notCompared: [] },
        rows: [{ option: "opt_a", label: "Option A", changedIds: [], skippedIds: [], notCompared: [] }],
        warnings: [],
      },
    });
    // Pretend g011-options was previously deleted (tombstone in occupiedIds).
    const occupied = new Set([...existingNotes.map((n) => n.id), userNote.id, "g011-options"]);
    const cmds = siteSummaryRefreshCommands(updated, "sheet-g011", "sheet-g011-summary", [...existingNotes, userNote], occupied);
    // Updates existing g011-* notes in place, creates options note with fresh -r2 id, never deletes user-callout.
    expect(cmds.some((c) => c.type === "edit_text_note" && c.itemId === "g011-title")).toBe(true);
    expect(cmds.some((c) => c.type === "edit_text_note" && c.itemId === "g011-footer")).toBe(true);
    expect(cmds.some((c) => c.type === "create_text_note" && c.itemId === "g011-options-r2")).toBe(true);
    expect(cmds.some((c) => c.type === "delete_text_note" && c.itemId === "user-callout")).toBe(false);
    expect(cmds.some((c) => c.type === "create_sheet")).toBe(false);
  });

  it("omits the design risk block when risk is omitted or null", () => {
    const omitted = siteSummary({ basis: BASIS, zoning: zoning(), proForma: proForma() });
    const nulled = siteSummary({ basis: BASIS, zoning: zoning(), proForma: proForma(), risk: null });
    expect(omitted.blocks.map((b) => b.name)).toEqual(["zoning", "yield", "cost", "carbon"]);
    expect(nulled.blocks.map((b) => b.name)).toEqual(["zoning", "yield", "cost", "carbon"]);
  });

  it("prints the optional design risk block with counts by source, unlocated bucket, highest-density rooms/levels, and zero blended score", () => {
    const risk: SiteSummaryRiskRead = {
      bucket: "room",
      units: "imperial",
      areaUnit: "sf",
      densityPer: "1,000 sf",
      sources: ["clashes", "ruleset:documents", "questions:open"],
      totals: { clashes: 4, "ruleset:documents": 2, "questions:open": 2 },
      buckets: [
        {
          key: "room:r-office", levelId: "L1", levelName: "Level 1", roomId: "r-office", roomNumber: "103", roomName: "Open Office",
          area: 2000, counts: { clashes: 2, "ruleset:documents": 0, "questions:open": 1 }, total: 3,
          density: { clashes: 1, "ruleset:documents": 0, "questions:open": 0.5, total: 1.5 },
        },
        {
          key: "room:r-plant", levelId: "L2", levelName: "Level 2", roomId: "r-plant", roomNumber: "201", roomName: "Plant",
          area: 400, counts: { clashes: 1, "ruleset:documents": 1, "questions:open": 1 }, total: 3,
          density: { clashes: 2.5, "ruleset:documents": 2.5, "questions:open": 2.5, total: 7.5 },
        },
        {
          key: "room:r-store", levelId: "L2", levelName: "Level 2", roomId: "r-store", roomNumber: "202", roomName: "Store",
          area: 400, counts: { clashes: 0, "ruleset:documents": 0, "questions:open": 0 }, total: 0,
          density: { clashes: 0, "ruleset:documents": 0, "questions:open": 0, total: 0 }, changed: 2,
        },
        {
          key: "level:L2", levelId: "L2", levelName: "Level 2",
          area: null, counts: { clashes: 1, "ruleset:documents": 0, "questions:open": 0 }, total: 1, density: null,
        },
      ],
      omittedBuckets: 2,
      unlocated: { total: 1, counts: { clashes: 0, "ruleset:documents": 1, "questions:open": 0 } },
      outside: 1,
      repeated: 2,
      notChecked: 3,
      changes: { label: "Issue 1 to Issue 2", located: 4, unlocated: 1 },
    };

    const s = siteSummary({ basis: BASIS, zoning: zoning(), proForma: proForma(), risk });
    expect(s.blocks.map((b) => b.name)).toEqual(["zoning", "yield", "cost", "carbon", "risk"]);
    const rb = block(s.blocks, "risk");
    expect(rb.state).toBe("computed");
    expect(rb.title).toBe("Design risk");
    expect(rb.rows.find((r) => r.key === "total_findings")).toMatchObject({
      value: "8 (7 located, 1 unlocated)",
      source: "checks.riskReport (clashes, ruleset:documents, questions:open)",
      state: "computed",
    });
    expect(rb.rows.find((r) => r.key === "counts_by_source")?.value).toBe("4 clashes, 2 lint (documents) findings, 2 open questions");
    expect(rb.rows.find((r) => r.key === "unlocated")?.value).toBe("1 (1 lint (documents) finding; no room or level)");
    // Ranked by density (Plant 7.5/1,000 sf > Open Office 1.5/1,000 sf > Level 2 no area); empty room with changed=2 excluded.
    expect(rb.rows.find((r) => r.key === "bucket_1")).toMatchObject({
      label: "201 Plant (Level 2)",
      value: "3 findings (1 clash, 1 lint (documents) finding, 1 open question); 7.5 / 1,000 sf (400 sf)",
    });
    expect(rb.rows.find((r) => r.key === "bucket_2")).toMatchObject({
      label: "103 Open Office (Level 1)",
      value: "3 findings (2 clashes, 1 open question); 1.5 / 1,000 sf (2,000 sf)",
    });
    expect(rb.rows.find((r) => r.key === "bucket_3")).toMatchObject({
      label: "Level 2 (no room)",
      value: "1 finding (1 clash); density n/a (no area)",
    });
    expect(rb.notes.join(" ")).toContain("Counts and density per 1,000 sf shown side by side; no composite score");
    expect(rb.notes.join(" ")).toContain("2 more in checks.riskReport");
    expect(rb.notes.join(" ")).toContain("only within supplied locations");
    expect(rb.notes.join(" ")).toContain("3 not-checked rules excluded");
    expect(rb.notes.join(" ")).toContain("1 finding outside filter");
    expect(rb.notes.join(" ")).toContain("2 shared findings counted once");
    expect(rb.notes.join(" ")).toContain("changes (Issue 1 to Issue 2): 4 located, 1 unlocated");

    const lines = siteSummaryBlockLines(rb, 4).map((l) => l.text).join("\n");
    expect(lines).toContain("5   DESIGN RISK   [COMPUTED]");
    expect(lines).not.toMatch(/\b(RISK SCORE|COMPOSITE SCORE: \d|GO|NO GO|PASS|FAIL)\b/);

    // Note layout fits cleanly on one sheet and mentions design risk in scope.
    const cmds = siteSummaryNoteCommands(s, "sheet-1", "ss");
    const notes = cmds.filter((c) => c.type === "create_text_note");
    expect(notes.map((n) => n.itemId)).toEqual(["ss-title", "ss-scope", "ss-zoning", "ss-yield", "ss-cost", "ss-carbon", "ss-risk", "ss-footer"]);
    expect(JSON.stringify(notes.find((n) => n.itemId === "ss-scope"))).toContain("design risk");
  });

  it("formats metric design risk density in 100 m², handles zero findings, and fails closed when no sources were evaluated", () => {
    const metricRisk: SiteSummaryRiskRead = {
      bucket: "level",
      units: "metric",
      areaUnit: "m²",
      densityPer: "100 m²",
      sources: ["clashes", "questions:open"],
      totals: { clashes: 2, "questions:open": 1 },
      buckets: [
        {
          key: "level:L1", levelId: "L1", levelName: "Level 1",
          area: 150, counts: { clashes: 2, "questions:open": 1 }, total: 3,
          density: { clashes: 1.33, "questions:open": 0.67, total: 2 },
        },
      ],
      omittedBuckets: 0,
      unlocated: { total: 0, counts: { clashes: 0, "questions:open": 0 } },
      outside: 0,
      repeated: 0,
      notChecked: 0,
    };
    const metricSummary = siteSummary({ basis: BASIS, zoning: zoning(), units: "metric", risk: metricRisk });
    const rb = block(metricSummary.blocks, "risk");
    expect(rb.rows.find((r) => r.key === "unlocated")?.value).toBe("0");
    expect(rb.rows.find((r) => r.key === "bucket_1")).toMatchObject({
      label: "Level 1",
      value: "3 findings (2 clashes, 1 open question); 2.0 / 100 m² (150 m²)",
    });
    expect(rb.notes[0]).toContain("100 m²");

    const zeroRisk: SiteSummaryRiskRead = {
      ...metricRisk,
      totals: { clashes: 0, "questions:open": 0 },
      buckets: [],
    };
    const zeroBlock = block(siteSummary({ basis: BASIS, zoning: zoning(), risk: zeroRisk }).blocks, "risk");
    expect(zeroBlock.state).toBe("computed");
    expect(zeroBlock.rows.find((r) => r.key === "total_findings")?.value).toBe("0 (0 located, 0 unlocated)");
    expect(zeroBlock.rows.find((r) => r.key === "top_locations")?.value).toBe("None (0 located findings)");

    const emptySources: SiteSummaryRiskRead = { ...zeroRisk, sources: [] };
    const failClosed = block(siteSummary({ basis: BASIS, zoning: zoning(), risk: emptySources }).blocks, "risk");
    expect(failClosed).toMatchObject({ state: "not_set", rows: [] });
  });
});
