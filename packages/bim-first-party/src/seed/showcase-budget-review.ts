// SPDX-License-Identifier: Apache-2.0
import { CAMPUS_KEY_PLAN } from "./showcase-campus-labels";
import {
  asElementId,
  costReportDigest,
  elementValues,
  isReadonlyArray,
  payloadDigest,
  pricedTakeoffToCostReport,
  priceTakeoff,
  priceQuantityDeltas,
  quantityDeltasBetween,
  reconcileCostReports,
  utf8Bytes,
  type Command,
  type CostLineComparison,
  type CostRate,
  type CostReport,
  type CostSourceDef,
  type ModelState,
} from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";

const FT = 304.8;
const pt = (x: number, y: number) => ({ x: Math.round(x), y: Math.round(y) });

function fmtUsd(minor: number | undefined): string {
  if (minor === undefined) return "—";
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor) / 100;
  return `${sign}$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Sheet G-901: Unified Campus 5D Budget vs. Live-Priced Model Estimate Reconciliation.
 * Runs `priceTakeoff()` directly against the live Showcase 3D model's CSI MasterFormat 2018
 * quantities, converts the `PricedTakeoff` via `pricedTakeoffToCostReport()`, and reconciles
 * the resulting live `detail_estimate` against the owner's pinned `approved_budget`.
 */
export function showcaseBudgetReview(model: ModelState): readonly Command[] {
  const scope = { projectId: model.modelId, scopeId: "campus-mep-and-data-hall", basis: "direct-costs-before-tax", currency: "USD" };
  const usd = (minor: number) => ({ minor, currency: scope.currency });
  const active = elementValues(model.elements).filter((el) => !("deleted" in el && el.deleted));
  const idsWithCode = (code: string) =>
    active
      .filter((el) => "classification" in el && isReadonlyArray(el.classification) && el.classification.some((c) => c.system === "firm:csi_2018" && c.code === code))
      .map((el) => el.id)
      .sort();

  const party = { kind: "gc" as const, id: "00000000-0000-4000-8000-000000000001", label: "Campus Reference Estimator (Local)" };
  const rate = (code: string, measure: string, per: string, minor: number): CostRate => ({
    classification: { system: "firm:csi_2018", code },
    measure,
    per,
    unitRate: usd(minor),
    provenance: { ownedBy: { party: party.id }, source: "campus-ref-2026", date: "2026-12-01" },
  });
  const campusPriceBook: CostSourceDef = {
    id: "campus-ref-2026",
    party,
    visibility: { kind: "party_only" },
    basis: "estimate",
    currency: "USD",
    effectiveDate: "2026-12-01",
    rates: () => [
      rate("03 30 00", "qto.volume", "yd3", 68_500),
      rate("05 12 00", "qto.length", "ft", 14_500),
      rate("22 30 00", "qto.count", "ea", 925_000),
      rate("23 74 00", "qto.count", "ea", 2_425_000),
      rate("23 64 26", "qto.length", "ft", 32_000),
      // The code covers the cooling pipe too, which the length rate prices: a count rate is for the machines only.
      { ...rate("23 64 26", "qto.count", "ea", 6_800_000), classId: "mep.mechanical_equipment" },
      rate("26 24 00", "qto.count", "ea", 8_500_000),
      rate("26 25 00", "qto.length", "ft", 42_000),
      rate("27 05 36", "qto.length", "ft", 16_500),
      rate("27 11 16", "qto.count", "ea", 1_250_000),
      // Native class/system rates (no CSI classification required): separate domestic water vs sanitary piping & electrical conductors
      {
        classId: "mep.pipe",
        systemKind: "domestic_cold_water",
        measure: "qto.length",
        per: "ft",
        unitRate: usd(3_400),
        provenance: { ownedBy: { party: party.id }, source: "campus-ref-2026", date: "2026-12-01" },
      },
      {
        classId: "mep.pipe",
        systemKind: "sanitary",
        measure: "qto.length",
        per: "ft",
        unitRate: usd(4_200),
        provenance: { ownedBy: { party: party.id }, source: "campus-ref-2026", date: "2026-12-01" },
      },
      {
        classId: "mep.service_link",
        measure: "qto.conductor_length",
        per: "ft",
        unitRate: usd(450),
        provenance: { ownedBy: { party: party.id }, source: "campus-ref-2026", date: "2026-12-01" },
      },
    ],
  };

  // 1. Live in-memory 5D pricing directly from the Showcase 3D model's QTO
  const livePriced = priceTakeoff(model, campusPriceBook.id, party.id, { sources: [campusPriceBook] });

  // Hypothetical only: a pad footing without the type that states its thickness. It is priced at an assumed one, and the price says so.
  const [pad] = active.flatMap((el) => (el.id === "ftg-1a" && el.kind === "component" ? [{ ...el, typeId: undefined, classification: [{ system: "firm:csi_2018", code: "03 30 00" }] }] : []));
  const padPrice = pad && priceTakeoff({ ...model, elements: { [pad.id]: pad } }, campusPriceBook.id, party.id, { sources: [campusPriceBook] });
  const padAssumed = padPrice?.assumed?.[0];

  // Hypothetical removal only. Measure this header without changing the campus estimate.
  const headerId = "show-hall-supply-s1";
  const withoutHeader = { ...model.elements };
  delete withoutHeader[headerId];
  const removal = quantityDeltasBetween(model.elements, withoutHeader, [headerId], { system: "firm:csi_2018" });
  const change = priceQuantityDeltas(removal, activePackSet(), campusPriceBook.id, party.id, [campusPriceBook]);
  const credit = change.coverage.status === "complete" && change.lines.length ? fmtUsd(change.total.minor) : "UNPRICED";

  // The book rates cold-water pipe by its system, not by a code. The change says which system it is in, so that rate applies.
  // The tees cut into the main go with it. The budget's book has no rate for fittings, so this change uses one that does.
  const mainId = "dcw-main-s4";
  const withFittings: CostSourceDef = {
    ...campusPriceBook,
    rates: () => [
      ...campusPriceBook.rates(),
      { classId: "mep.run_fitting", systemKind: "domestic_cold_water", measure: "qto.count", per: "ea", unitRate: usd(4_500), provenance: { ownedBy: { party: party.id }, source: "campus-ref-2026", date: "2026-12-01" } },
    ],
  };
  const removedIds = [mainId, ...active.flatMap((el) => (el.kind === "run_fitting" && el.host?.segmentId === mainId ? [el.id] : []))];
  const withoutMain = { ...model.elements };
  for (const id of removedIds) delete withoutMain[id];
  const mainRemoval = quantityDeltasBetween(model.elements, withoutMain, removedIds, { system: "firm:csi_2018", explain: true });
  const mainChange = priceQuantityDeltas(mainRemoval, activePackSet(), campusPriceBook.id, party.id, [withFittings]);
  const mainPart = (measure: string) => ({
    what: mainRemoval.filter((d) => d.measure === measure).map((d) => d.label).join(", ") || "quantity unavailable",
    credit: mainChange.coverage.status === "complete" ? fmtUsd(mainChange.lines.filter((l) => l.measure === measure).reduce((sum, l) => sum + l.amount.minor, 0)) : "UNPRICED",
  });
  const mainPipe = mainPart("qto.length");
  const mainFittings = mainPart("qto.count");

  // Hypothetical code only: nothing measures a conduit bend, so a price names one that carries a cost code.
  const bend = active.find((el) => el.kind === "run_fitting" && el.domain === "conduit");
  const codedBend = bend && { ...bend, classification: [{ system: "firm:csi_2018", code: "26 24 00" }] };
  const bendGap = codedBend && priceTakeoff({ ...model, elements: { [codedBend.id]: codedBend } }, campusPriceBook.id, party.id, { sources: [campusPriceBook] }).unpriced[0];

  // Hypothetical code and height only: a wall and a copy of it without the height its volume needs. A price names the copy beside the one it can price.
  const [wall] = active.flatMap((el) => (el.kind === "wall" && !el.bodyProfile ? [{ ...el, classification: [{ system: "firm:csi_2018", code: "03 30 00" }] }] : []));
  const flatWall = wall && { ...wall, id: asElementId(`${wall.id}-no-height`), height: 0 };
  const wallPrice = wall && flatWall && priceTakeoff({ ...model, elements: { [wall.id]: wall, [flatWall.id]: flatWall } }, campusPriceBook.id, party.id, { sources: [campusPriceBook] });
  const wallGap = wallPrice?.lines.length ? wallPrice.unpriced.find((l) => l.elementIds?.includes(flatWall?.id ?? "")) : undefined;

  const budgetWorkbookDigest = payloadDigest(utf8Bytes("campus-approved-budget-xlsx:r2"));
  const estimateWorkbookDigest = payloadDigest(utf8Bytes("campus-live-qto-priced:r5"));

  // 2. Convert live PricedTakeoff -> canonical PinnedCostReport via kernel bridge `pricedTakeoffToCostReport`
  const liveEstimate = pricedTakeoffToCostReport(livePriced, {
    id: "campus-live-qto-estimate",
    revision: `model-r${model.revision}`,
    scope,
    lineMap: {
      "firm:csi_2018:03 30 00": { category: "Bldg B — Shell & Structure", line: "Concrete slabs & pad footings (03 30 00)" },
      "firm:csi_2018:05 12 00": { category: "Bldg B — Shell & Structure", line: "Structural steel columns & girders (05 12 00)" },
      "firm:csi_2018:22 30 00": { category: "Bldg A — HVAC & Plumbing", line: "Water heater & backflow (22 30 00)" },
      "firm:csi_2018:23 74 00": { category: "Bldg A — HVAC & Plumbing", line: "RTU and exhaust fan (23 74 00)" },
      "class:mep.pipe": { category: "Bldg A — HVAC & Plumbing", line: "Domestic water & sanitary piping (native class/system QTO)" },
      "class:mep.service_link": { category: "Bldg A — Electrical Distribution", line: "Branch circuit conductors (native qto.conductor_length)" },
      "firm:csi_2018:23 64 26": {
        category: "Bldg B — Data Hall Cooling",
        line: "Liquid cooling supply & return + chillers (23 64 26)",
        evidence: { assetRef: "campus-live-qto.xlsx", digest: estimateWorkbookDigest, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Estimate", range: "B15:G15" } },
      },
      "firm:csi_2018:26 24 00": { category: "Bldg B — Critical Plant & IT", line: "2N Generators, UPS, Switchboards & Transformers (26 24 00)" },
      "firm:csi_2018:26 25 00": {
        category: "Bldg B — Data Hall Power",
        line: "Open data cable tray & 2N busway (26 25 00 / 27 05 36)",
        evidence: { assetRef: "campus-live-qto.xlsx", digest: estimateWorkbookDigest, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Estimate", range: "B14:G14" } },
      },
      "firm:csi_2018:27 05 36": {
        category: "Bldg B — Data Hall Power",
        line: "Open data cable tray & 2N busway (26 25 00 / 27 05 36)",
        evidence: { assetRef: "campus-live-qto.xlsx", digest: estimateWorkbookDigest, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Estimate", range: "B14:G14" } },
      },
      "firm:csi_2018:27 11 16": { category: "Bldg B — Critical Plant & IT", line: "48× 42U IT Server & 4× MMR Racks (27 11 16)" },
    },
    objectIdsByTakeoffKey: {
      "03 30 00": idsWithCode("03 30 00"),
      "05 12 00": idsWithCode("05 12 00"),
      "22 30 00": idsWithCode("22 30 00"),
      "23 74 00": idsWithCode("23 74 00"),
      "23 64 26": idsWithCode("23 64 26"),
      "26 24 00": idsWithCode("26 24 00"),
      "26 25 00": idsWithCode("26 25 00"),
      "27 05 36": idsWithCode("27 05 36"),
      "27 11 16": idsWithCode("27 11 16"),
    },
  });

  // Helper to read live priced sum for a line so exact-match baseline rows track real model QTO while intentional variances stay obvious
  const liveTotalFor = (lineName: string) =>
    liveEstimate.report.lines.filter((l) => l.line === lineName).reduce((sum, l) => sum + l.amount.minor, 0);

  // 3. Owner's Approved Budget (pinned workbook with Excel DocumentEvidenceAnchors)
  const budget: CostReport = {
    id: "campus-approved-budget",
    revision: "R2",
    kind: "approved_budget",
    scope,
    lines: [
      {
        category: "Bldg A — HVAC & Plumbing",
        line: "RTU and exhaust fan (23 74 00)",
        sourceLine: "Budget!B12:F12",
        amount: usd(liveTotalFor("RTU and exhaust fan (23 74 00)") - 1), // 1 cent within rounding tolerance!
        evidence: { assetRef: "campus-approved-budget.xlsx", digest: budgetWorkbookDigest, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Budget", range: "B12:F12" } },
      },
      { category: "Bldg A — HVAC & Plumbing", line: "Controls allowance (unmodeled)", sourceLine: "Budget!B13:F13", amount: usd(1_250_000) },
      { category: "Bldg A — HVAC & Plumbing", line: "Water heater & backflow (22 30 00)", sourceLine: "Budget!B17:F17", amount: usd(Math.max(0, liveTotalFor("Water heater & backflow (22 30 00)") - 250_000)) },
      { category: "Bldg A — HVAC & Plumbing", line: "Domestic water & sanitary piping (native class/system QTO)", sourceLine: "Budget!B18:F18", amount: usd(liveTotalFor("Domestic water & sanitary piping (native class/system QTO)")) },
      { category: "Bldg A — Electrical Distribution", line: "Branch circuit conductors (native qto.conductor_length)", sourceLine: "Budget!B18A:F18A", amount: usd(liveTotalFor("Branch circuit conductors (native qto.conductor_length)")) },
      { category: "Bldg B — Shell & Structure", line: "Concrete slabs & pad footings (03 30 00)", sourceLine: "Budget!B19:F19", amount: usd(liveTotalFor("Concrete slabs & pad footings (03 30 00)")) },
      { category: "Bldg B — Shell & Structure", line: "Structural steel columns & girders (05 12 00)", sourceLine: "Budget!B20:F20", amount: usd(liveTotalFor("Structural steel columns & girders (05 12 00)")) },
      {
        category: "Bldg B — Data Hall Power",
        line: "Open data cable tray & 2N busway (26 25 00 / 27 05 36)",
        sourceLine: "Budget!B22:F22",
        amount: usd(liveTotalFor("Open data cable tray & 2N busway (26 25 00 / 27 05 36)")),
        evidence: { assetRef: "campus-approved-budget.xlsx", digest: budgetWorkbookDigest, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Budget", range: "B22:F22" } },
      },
      {
        category: "Bldg B — Data Hall Cooling",
        line: "Liquid cooling supply & return + chillers (23 64 26)",
        sourceLine: "Budget!B23:F23",
        amount: usd(Math.max(0, liveTotalFor("Liquid cooling supply & return + chillers (23 64 26)") - 3_400_000)),
        evidence: { assetRef: "campus-approved-budget.xlsx", digest: budgetWorkbookDigest, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Budget", range: "B23:F23" } },
      },
      { category: "Bldg B — Critical Plant & IT", line: "2N Generators, UPS, Switchboards & Transformers (26 24 00)", sourceLine: "Budget!B24:F24", amount: usd(liveTotalFor("2N Generators, UPS, Switchboards & Transformers (26 24 00)")) },
      { category: "Bldg B — Critical Plant & IT", line: "48× 42U IT Server & 4× MMR Racks (27 11 16)", sourceLine: "Budget!B25:F25", amount: usd(liveTotalFor("48× 42U IT Server & 4× MMR Racks (27 11 16)")) },
    ],
  };

  const report = reconcileCostReports({ report: budget, digest: costReportDigest(budget) }, liveEstimate, { roundingTolerance: usd(1) });
  const statusLabel: Readonly<Record<CostLineComparison["status"], string>> = {
    match: "EXACT MATCH",
    within_rounding: "WITHIN ROUNDING",
    material_difference: "MATERIAL VARIANCE",
    missing_budget: "MISSING BUDGET",
    missing_estimate: "MISSING ESTIMATE",
  };
  const objCount = (row: CostLineComparison) => new Set(row.estimate?.rows.flatMap((entry) => entry.objectIds ?? []) ?? []).size;
  const srcPin = (row: CostLineComparison) => row.budget?.sourceLine ?? row.estimate?.rows[0]?.sourceLine ?? "—";
  const variance = (row: CostLineComparison) => {
    if (!row.budget || !row.estimate) return "—";
    const diff = row.estimate.amount.minor - row.budget.amount.minor;
    return diff === 0 ? "$0.00" : `${diff > 0 ? "+" : ""}${fmtUsd(diff)}`;
  };

  const sheetId = "sheet-g901-budget-review";

  return [
    {
      type: "create_view",
      viewId: "view-5d-campus-key",
      name: "5D Cost Scope Key Plan (Unified Campus Buildings A & B)",
      viewType: "floor_plan",
      crop: { min: pt(-48 * FT, -40 * FT), max: pt(260 * FT, 108 * FT) },
      props: { level: "Level 1", scale: 360, cutHeightMm: 1400, discipline: "architecture", ...CAMPUS_KEY_PLAN },
    },
    { type: "create_sheet", sheetId, number: "G-901", name: "CAMPUS 5D BUDGET & LIVE QTO ESTIMATE", discipline: "general", group: "General", sortOrder: 901 },
    { type: "place_viewport", viewportId: "vp-5d-campus-key", sheetId, viewId: "view-5d-campus-key", center: { x: 385, y: 165 } },
    {
      type: "add_field_block",
      itemId: "note-g901-budget-review",
      sheetId,
      at: { x: 45, y: 268 },
      textSize: 2.35,
      block: {
        title: "CAMPUS 5D BUDGET VS. LIVE-PRICED 3D MODEL QTO RECONCILIATION (USD — DIRECT COSTS BEFORE TAX)",
        graphics: { maxWidthMm: 380 },
        template: [
          "Trade / Building | Cost Line (CSI 2018) | Approved Budget | Live Priced QTO | Variance | Model Elements | Evidence Pin | Standing",
          ...report.lines.map((row) =>
            `${row.category} | ${row.line} | ${fmtUsd(row.budget?.amount.minor)} | ${fmtUsd(row.estimate?.amount.minor)} | ${variance(row)} | ${objCount(row)} cited | ${srcPin(row)} | ${statusLabel[row.status]}`,
          ),
          "Section: Live 5D Pipeline Governance Summary",
          "Approved Budget | Live QTO Estimate | Live Priced Total | Pricing Coverage | Variances | Net Scope Ruling",
          `${report.budget.id} (${report.budget.revision}) | ${report.estimate.id} (${report.estimate.revision}) | ${fmtUsd(livePriced.total.minor)} | ${livePriced.coverage.status.toUpperCase()} (${livePriced.coverage.pricedCount} priced / ${livePriced.coverage.unpricedCount} unpriced) | ${report.overall.materialLines} | ${report.overall.netStatus === "incomplete" ? "INCOMPLETE SCOPE — NET WITHHELD" : statusLabel[report.overall.netStatus]}`,
          `Assumed quantity example — Price a 5 ft pad footing with no thickness 03 30 00 · ${padPrice && padAssumed ? `${fmtUsd(padPrice.total.minor)}, ASSUMED: ${padAssumed.basis}` : "footing unavailable"} · Excluded from the budget above`,
          `Change order example — Remove chilled-water header (${removal[0]?.label ?? "quantity unavailable"}) · ${credit} · Excluded from the budget above`,
          `Change order example — Remove cold-water main (${mainPipe.what}) · ${mainPipe.credit} at the book's domestic cold water rate · Excluded from the budget above`,
          `Fitting example — The tees on that main go with it (${mainFittings.what}) · ${mainFittings.credit} at ${fmtUsd(4_500)} a fitting · Excluded from the budget above`,
          `Unmeasured item example — Code one conduit bend 26 24 00 · ${bendGap ? `UNPRICED: ${bendGap.reason}` : "bend unavailable"} · Excluded from the budget above`,
          `Missing measurement example — Code two like walls 03 30 00, one with no height · ${wallGap ? `ONE PRICED, ONE UNPRICED: ${wallGap.reason}` : "walls unavailable"} · Excluded from the budget above`,
          "INFO: Detailed Estimate rows above are priced LIVE from the 3D model's CSI 2018 + native class/system QTO via priceTakeoff() -> pricedTakeoffToCostReport(). Open Schedules -> Campus Quantity Takeoff -> Price with... to inspect Material/Labor/Crew breakdown & Contractor Bid Leveling.",
        ].join("\n"),
      },
    },
    // Native vector 5D Cost Comparison Bar Chart (Approved Budget vs. Live Priced QTO per trade category)
    ...(() => {
      const cx0 = 45;
      const cx1 = 725;
      const cy0 = 442;
      const lblW = 165;
      const barX0 = cx0 + lblW;
      const barMaxW = cx1 - barX0 - 85;
      const rowH = 19;
      const cats = report.categories;
      const maxMinor = Math.max(1, ...cats.flatMap((c) => [c.budget.minor, c.estimate.minor]));
      const cy1 = cy0 + 18 + cats.length * rowH + 10;
      const chart: Command[] = [
        { type: "add_drawing_item", itemId: "cost-chart-frame", ownerId: sheetId, shape: "rect", points: [{ x: cx0, y: cy0 }, { x: cx1, y: cy1 }], lineStyle: { weight: "medium" } },
        { type: "add_drawing_item", itemId: "cost-chart-hdr-bg", ownerId: sheetId, shape: "region", points: [{ x: cx0, y: cy0 }, { x: cx1, y: cy0 }, { x: cx1, y: cy0 + 14 }, { x: cx0, y: cy0 + 14 }], fill: { pattern: "solid", grey: 0.9, tone: "halftone" } },
        { type: "add_drawing_item", itemId: "cost-chart-title", ownerId: sheetId, shape: "text", points: [{ x: cx0 + 4, y: cy0 + 9 }], text: "5D COST COMPARISON BY TRADE CATEGORY — APPROVED BUDGET (SOLID) VS. LIVE PRICED QTO (HATCHED)", textSize: 2.4 },
      ];
      cats.forEach((cat, idx) => {
        const y = cy0 + 18 + idx * rowH;
        const bw = Math.max(3, (cat.budget.minor / maxMinor) * barMaxW);
        const ew = Math.max(3, (cat.estimate.minor / maxMinor) * barMaxW);
        chart.push(
          { type: "add_drawing_item", itemId: `cost-cat-lbl-${idx}`, ownerId: sheetId, shape: "text", points: [{ x: cx0 + 4, y: y + 11 }], text: cat.category, textSize: 2.1 },
          { type: "add_drawing_item", itemId: `cost-cat-bud-${idx}`, ownerId: sheetId, shape: "region", points: [{ x: barX0, y: y + 2 }, { x: barX0 + bw, y: y + 2 }, { x: barX0 + bw, y: y + 9 }, { x: barX0, y: y + 9 }], fill: { pattern: "solid", grey: 0.25, tone: "ink" }, lineStyle: { weight: "thin" } },
          { type: "add_drawing_item", itemId: `cost-cat-bud-txt-${idx}`, ownerId: sheetId, shape: "text", points: [{ x: barX0 + bw + 3, y: y + 7.5 }], text: `Budget: ${fmtUsd(cat.budget.minor)}`, textSize: 1.8 },
          { type: "add_drawing_item", itemId: `cost-cat-est-${idx}`, ownerId: sheetId, shape: "region", points: [{ x: barX0, y: y + 10.5 }, { x: barX0 + ew, y: y + 10.5 }, { x: barX0 + ew, y: y + 17.5 }, { x: barX0, y: y + 17.5 }], fill: { pattern: "diagonal", grey: 0.45, spacingMm: 1.6, tone: "ink" }, lineStyle: { weight: "thin" } },
          { type: "add_drawing_item", itemId: `cost-cat-est-txt-${idx}`, ownerId: sheetId, shape: "text", points: [{ x: barX0 + ew + 3, y: y + 16 }], text: `Live QTO: ${fmtUsd(cat.estimate.minor)}`, textSize: 1.8 },
        );
      });
      return chart;
    })(),
  ];
}
