// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { developmentCashFlow, schematicProForma, type CashFlowReport, type ProFormaInput, type ProFormaReport } from "@permitzip/bim-pack-development";
import { formatMoney, money } from "@permitzip/bim-units";

/**
 * G-908: a schematic development pro forma worked from a massing in the model.
 * Two buildings in two construction stages, clear of the campus in their own
 * hidden group: a residential wrap round a two-deck garage (stage 1) and a
 * residential liner beside a one-deck garage (stage 2). A third building was
 * there before the job, so its floor earns rent and adds no hard cost. The sheet's figures are
 * `schematicProForma` (the script kit's `cost.proForma`) over those floors, with
 * PLACEHOLDER assumptions that live here, never in the model: the floors carry
 * only their use, building and stall count. One line gives what the existing
 * building earns while the others are built (`cost.cashFlow`).
 */
const FT = 304.8;
export const PRO_FORMA_GROUP = "group-g908-pro-forma";
export const PRO_FORMA_STAGES = ["stage-g908-phase-1", "stage-g908-phase-2"] as const;
/** The pro forma's column for the building already there, which no construction stage builds. */
export const PRO_FORMA_EXISTING = "unstaged";
const VIEW = "view-g908-pro-forma-massing";
const SHEET = "sheet-g908-pro-forma";

// Clear of the campus and of A-1080's garage (x 300,000 to 318,288 mm).
const placed = (xFt: number, yFt: number) => ({ x: Math.round(330_000 + xFt * FT), y: Math.round(-300_000 + yFt * FT) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [placed(x0, y0), placed(x1, y0), placed(x1, y1), placed(x0, y1)];

interface Floor {
  readonly id: string;
  readonly level: "L1" | "L2";
  readonly outline: ReturnType<typeof rect>;
  readonly hole?: ReturnType<typeof rect>;
  readonly use: "residential" | "parking_garage";
  readonly building: string;
  readonly stalls?: number;
  /** Absent: there before the job, in the Existing phase. */
  readonly stage?: (typeof PRO_FORMA_STAGES)[number];
}

const CORE = rect(30, 30, 150, 90);
const FLOORS: readonly Floor[] = [
  // Building 1, the wrap: a 120 x 60 ft garage core of 40 stalls a deck, ringed by 30 ft deep apartments.
  ...(["L1", "L2"] as const).flatMap((level): Floor[] => [
    { id: `g908-wrap-garage-${level}`, level, outline: CORE, use: "parking_garage", building: "Building 1 (wrap)", stalls: 40, stage: PRO_FORMA_STAGES[0] },
    { id: `g908-wrap-res-${level}`, level, outline: rect(0, 0, 180, 120), hole: CORE, use: "residential", building: "Building 1 (wrap)", stage: PRO_FORMA_STAGES[0] },
  ]),
  // Building 2, the liner: a 90 x 60 ft one-deck garage (stalls not counted in the model) and a 90 x 30 ft residential bar on two levels.
  { id: "g908-liner-garage-L1", level: "L1", outline: rect(200, 0, 290, 60), use: "parking_garage", building: "Building 2 (liner)", stage: PRO_FORMA_STAGES[1] },
  { id: "g908-liner-res-L1", level: "L1", outline: rect(200, 60, 290, 90), use: "residential", building: "Building 2 (liner)", stage: PRO_FORMA_STAGES[1] },
  { id: "g908-liner-res-L2", level: "L2", outline: rect(200, 60, 290, 90), use: "residential", building: "Building 2 (liner)", stage: PRO_FORMA_STAGES[1] },
  // Building 3: a 90 x 25 ft row of apartments that stays.
  { id: "g908-existing-res-L1", level: "L1", outline: rect(200, 100, 290, 125), use: "residential", building: "Building 3 (existing)" },
];

/** The massing: floors with a use, a building and (where modelled) a stall count. No money. */
export function showcaseProFormaMassing(): readonly Command[] {
  return [
    { type: "create_group", groupId: PRO_FORMA_GROUP, name: "G-908 Pro forma massing", description: "A schematic massing, two new buildings and one existing, the G-908 pro forma reads, shown only on G-908.", defaultVisibility: "hide" },
    { type: "add_construction_stage", stageId: PRO_FORMA_STAGES[0], name: "PF-1 Wrap and garage" },
    { type: "add_construction_stage", stageId: PRO_FORMA_STAGES[1], name: "PF-2 Liner and garage" },
    ...FLOORS.map((f): Command => ({
      type: "create_element", elementId: f.id, kind: "slab", levelId: f.level, classId: "struct.floor_deck",
      placement: { kind: "area", outline: f.outline, ...(f.hole ? { holes: [f.hole] } : {}) },
      size: { thicknessMm: Math.round(10 * 25.4) },
      values: { "struct.occupancy": f.use, "development.building": f.building, ...(f.stalls !== undefined ? { "development.parking_stalls": f.stalls } : {}) },
    })),
    { type: "assign_elements_to_group", groupId: PRO_FORMA_GROUP, ids: FLOORS.map((f) => f.id) },
    ...PRO_FORMA_STAGES.map((stageId): Command => ({ type: "set_construction_stage", elementIds: FLOORS.filter((f) => f.stage === stageId).map((f) => f.id), stageId })),
    { type: "set_element_phases", ids: FLOORS.filter((f) => !f.stage).map((f) => f.id), phaseCreated: "phase-existing" },
    {
      type: "create_view", viewId: VIEW, name: "Pro forma massing, Level 1", viewType: "floor_plan",
      crop: { min: placed(-10, -10), max: placed(300, 130) },
      props: { level: "Level 1", discipline: "architecture", scale: 192, groupDisplay: { [PRO_FORMA_GROUP]: "show" } },
    },
  ];
}

const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });

/** PLACEHOLDER assumptions for the demo only: replace each with a party's own. Kept here, never written to the model. */
export const SHOWCASE_PRO_FORMA_ASSUMPTIONS: ProFormaInput = {
  currency: "USD",
  columns: "stage",
  groups: [PRO_FORMA_GROUP],
  capRate: 0.055,
  vacancy: 0.05,
  opex: { shareOfIncome: 0.35 },
  softCostShare: 0.25,
  land: usd(2_500_000),
  targetProfit: { share: 0.15, of: "cost" },
  uses: {
    residential: {
      label: "Residential",
      hardCost: { amount: usd(185), per: "ft2" },
      rent: { amount: usd(2_600), per: "unit", period: "month" },
      // No units drawn yet: the counts come from here.
      units: { [PRO_FORMA_STAGES[0]]: 32, [PRO_FORMA_STAGES[1]]: 6, [PRO_FORMA_EXISTING]: 2 },
    },
    parking_garage: {
      label: "Structured parking",
      hardCost: { amount: usd(22_000), per: "stall" },
      rent: { amount: usd(90), per: "stall", period: "month" },
      vacancy: 0.1,
      // Phase 1's decks count 80 stalls in the model, so its 76 here is flagged and the model wins. Phase 2's come from here.
      stalls: { [PRO_FORMA_STAGES[0]]: 76, [PRO_FORMA_STAGES[1]]: 30 },
    },
  },
};

export function showcaseProForma(model: ModelState): ProFormaReport {
  return schematicProForma(model, SHOWCASE_PRO_FORMA_ASSUMPTIONS);
}

/** The same assumptions by month: stage 1 is built in 2027 and stage 2 in 2028. PLACEHOLDER dates, kept here too. */
export function showcaseCashFlow(model: ModelState): CashFlowReport {
  const { columns: _columns, ...assumptions } = SHOWCASE_PRO_FORMA_ASSUMPTIONS;
  return developmentCashFlow(model, {
    ...assumptions,
    timing: {
      landMonth: "2027-01", leaseUpMonths: 6, holdMonthsAfterBuild: 18, sellingCostShare: 0.02,
      stageDates: { [PRO_FORMA_STAGES[0]]: { start: "2027-01-01", finish: "2027-12-31" }, [PRO_FORMA_STAGES[1]]: { start: "2028-01-01", finish: "2028-12-31" } },
    },
  });
}

/** The sheet: the massing plan and the pro forma worked from it. */
export function showcaseProFormaSheet(model: ModelState): readonly Command[] {
  const r = showcaseProForma(model);
  const p = (text: string, bold = false) => ({ runs: [{ text, bold }] });
  const label = (key: string) => r.columns.find((c) => c.key === key)?.label ?? key;
  const counts = r.sources.filter((s) => s.quantity === "units" || s.quantity === "stalls");
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const a = r.assumptions;
  const cash = showcaseCashFlow(model);
  const building = cash.months.filter((m) => cash.buildEndMonth !== null && m.month <= cash.buildEndMonth);
  const keptIncome = money(building.reduce((sum, m) => sum + m.operatingIncome.minor, 0), cash.currency);
  return [
    { type: "create_sheet", sheetId: SHEET, number: "G-908", name: "SCHEMATIC DEVELOPMENT PRO FORMA", discipline: "general", group: "General", sortOrder: 908 },
    { type: "place_viewport", viewportId: "vp-g908-pro-forma-massing", sheetId: SHEET, viewId: VIEW, center: { x: 385, y: 140 } },
    {
      type: "create_text_note", itemId: "note-g908-pro-forma", ownerId: SHEET, at: { x: 45, y: 282 }, width: 680, textSize: 2.35,
      paragraphs: [
        p("SCHEMATIC PRO FORMA BY STAGE (USD) — PLACEHOLDER ASSUMPTIONS", true),
        p(r.table.header.join(" | "), true),
        ...r.table.rows.map((row) => p(row.join(" | "))),
        p(`Worked live from the massing at model revision ${r.basis.revision} with cost.proForma: GSF from each floor's use tag; units and stalls from the model where drawn, else the assumptions. Rents, costs, cap rate and land are the reader's own and are never saved in the model. Not for underwriting.`),
        p(`Assumptions: cap rate ${pct(a.capRate)} · vacancy ${pct(a.vacancy)} (parking 10.0%) · opex 35.0% of EGI · soft cost ${pct(a.softCostShare)} of hard · land $2.5M spread by GSF · target profit ${a.targetProfit ? `${pct(a.targetProfit.share)} on ${a.targetProfit.of}` : "none"}`),
        p(`Sources: ${counts.map((s) => `${label(s.column)} ${s.quantity} ${s.count} from ${s.source === "model" ? "the model" : "the assumptions"}`).join(" · ")}`),
        p(`By month (cost.cashFlow), built ${cash.buildStartMonth} to ${cash.buildEndMonth}: the existing building brings in ${formatMoney(keptIncome)} of net operating income over those ${building.length} months.`),
        ...[...r.warnings, ...cash.warnings.filter((w) => w.code === "existing_income")].map((w) => p(`WARNING: ${w.message}`)),
      ],
    },
  ];
}
