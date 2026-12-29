// SPDX-License-Identifier: Apache-2.0
import { drawingCaps, layoutNote, NOTE_LIMITS, noteContentProblem, sheetDrawingArea, type Command } from "@permitzip/bim-kernel";
import { formatMoney } from "@permitzip/bim-units";
import type { ProFormaReport } from "./schematic-pro-forma";

/**
 * A one-page site summary: zoning fit, yield, cost and carbon, each figure with
 * its source and state. It lines up reads that already exist and gives no
 * verdict. A block whose inputs are missing, unverified or withheld says so in
 * words, never as a number, and carbon reads "not estimated" until an
 * embodied-carbon read exists.
 *
 * The Development add-on imports no other add-on, so the zoning read comes in
 * as a plain record shaped like the civil site statistics (`civil.site_statistics`).
 */

/** The civil site statistics fields the zoning and yield blocks read. */
export interface SiteSummaryZoningRead {
  /** Inputs before preliminary defaults, and the scope of the geometry checks. */
  readonly controlBasis: {
    readonly parcelCount: number;
    readonly hasParcelArea: boolean;
    /** Every parking bay has a nonempty outline wholly inside this parcel. */
    readonly parkingWithinParcel: boolean;
    readonly floorsWithinParcel: boolean;
    readonly incompleteFloorArea?: true;
    readonly coverageWithinParcel: boolean;
    readonly imperviousExceedsParcel: boolean;
    readonly openSpaceAreaConflict: boolean;
    readonly zoningDistrict: string | null;
    readonly maxFar: number | null;
    readonly maxImperviousPct: number | null;
    readonly minOpenSpacePct: number | null;
    readonly parkingRatioPer1000Sf: number | null;
    readonly setbacksChecked: boolean;
    readonly easementsChecked: boolean;
  };
  readonly parcelId: string | null;
  readonly parcelName: string;
  readonly zoningDistrict: string;
  readonly totalGfaSqFt: number;
  readonly providedFar: number;
  readonly maxFar: number | null;
  readonly passFar: boolean;
  readonly imperviousBreakdown: { readonly imperviousPct: number; readonly maxImperviousPct: number | null; readonly passImpervious: boolean };
  readonly openSpace: { readonly openSpacePct: number; readonly minOpenSpacePct: number | null; readonly passOpenSpace: boolean };
  readonly parking: {
    readonly providedTotal: number;
    readonly requiredTotal: number;
    readonly ratioPer1000Sf: number;
    readonly passParking: boolean;
    readonly providedAda: number;
    readonly providedAdaVan: number;
    readonly requiredAda: number;
    readonly requiredAdaVan: number;
    /** General table for one future facility at the zoning target, separate from the spaces drawn. */
    readonly adaAtParkingTarget?: { readonly ada: number; readonly van: number };
    readonly passAda: boolean;
  };
  readonly setbacks: { readonly frontFt: number | null; readonly sideFt: number | null; readonly rearFt: number | null; readonly encroachments: readonly unknown[]; readonly passSetbacks: boolean };
  readonly easements: readonly unknown[];
  readonly passEasements: boolean;
}

/** The zoning controls the summary lists, in print order. */
export const SITE_SUMMARY_CONTROLS = ["far", "impervious", "openSpace", "parking", "ada", "setbacks", "easements"] as const;
export type SiteSummaryControl = (typeof SITE_SUMMARY_CONTROLS)[number];

/** Where a control's limit comes from. Only `verified: true` counts as checked against the code. */
export interface SiteSummarySource {
  readonly source: string;
  readonly verified?: boolean;
}

export interface SiteSummaryInput {
  readonly basis: { readonly modelId: string; readonly revision: number };
  /** The civil site statistics, or null when there is no read. */
  readonly zoning: SiteSummaryZoningRead | null;
  /** Each control's source. A control without one prints as unverified, with the default source. */
  readonly sources?: Partial<Record<SiteSummaryControl, SiteSummarySource>>;
  /** A pro forma worked from the party's own assumptions, or nothing: the cost block then says not set. */
  readonly proForma?: ProFormaReport | null;
  /** Print the cost amounts. Off by default: the rows say "withheld". */
  readonly showAmounts?: boolean;
}

/**
 * computed: worked from the model and stated inputs. not_set: an input is missing, so there is no figure.
 * unverified: a figure whose source is not checked. withheld: worked but not printed. not_estimated: no read exists.
 */
export type SiteSummaryState = "computed" | "not_set" | "unverified" | "withheld" | "not_estimated";

export interface SiteSummaryRow {
  readonly key: string;
  readonly label: string;
  /** The limit, for a zoning control; null elsewhere. */
  readonly limit: string | null;
  /** The figure as printed, or the state in words when there is none. */
  readonly value: string;
  /** A zoning control's result against its limit; null when there is no limit or it is not a control. */
  readonly result: "meets" | "does_not_meet" | null;
  readonly source: string;
  readonly state: SiteSummaryState;
}

export type SiteSummaryBlockName = "zoning" | "yield" | "cost" | "carbon";

export interface SiteSummaryBlock {
  readonly name: SiteSummaryBlockName;
  readonly title: string;
  /** not_set if any row is not set, else unverified, withheld or not_estimated if any row is, else computed. */
  readonly state: SiteSummaryState;
  readonly rows: readonly SiteSummaryRow[];
  readonly notes: readonly string[];
}

export interface SiteSummary {
  readonly schema: "site-summary/1";
  readonly basis: { readonly modelId: string; readonly revision: number };
  readonly parcel: { readonly id: string; readonly name: string; readonly district: string } | null;
  readonly blocks: readonly SiteSummaryBlock[];
  /** Printed at the foot of the page: no verdict, the model revision, where the amounts come from. */
  readonly footer: readonly string[];
}

const DEFAULT_SOURCE: Readonly<Record<SiteSummaryControl, string>> = {
  far: "FAR limit stored on the parcel",
  impervious: "Impervious limit stored on the parcel",
  openSpace: "Open space minimum stored on the parcel",
  parking: "Parking ratio stored on the parcel",
  ada: "2010 ADA 208.2 table, built into the read",
  setbacks: "Setback lines drawn on the parcel",
  easements: "Easements drawn on the parcel",
};

const num = (n: number, digits = 0) => n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const pct = (n: number) => `${num(n, 1)}%`;
const RANK: Readonly<Record<SiteSummaryState, number>> = { computed: 0, withheld: 1, not_estimated: 2, unverified: 3, not_set: 4 };

function blockState(rows: readonly SiteSummaryRow[]): SiteSummaryState {
  let worst: SiteSummaryState = "computed";
  for (const r of rows) if (RANK[r.state] > RANK[worst]) worst = r.state;
  return worst;
}

function control(
  key: SiteSummaryControl,
  label: string,
  limit: string | null,
  value: string,
  pass: boolean | null,
  sources: SiteSummaryInput["sources"],
  areaConflict = false,
): SiteSummaryRow {
  const stated = sources?.[key];
  const source = stated?.source.trim() || (limit === null ? "No limit supplied" : DEFAULT_SOURCE[key]);
  if (areaConflict) {
    return { key, label, limit, value: "Check model areas against parcel", result: null, source, state: limit === null ? "not_set" : "unverified" };
  }
  if (limit === null || pass === null) return { key, label, limit, value, result: null, source, state: "not_set" };
  return { key, label, limit, value, result: pass ? "meets" : "does_not_meet", source, state: stated?.verified === true && stated.source.trim() ? "computed" : "unverified" };
}

function zoningBlock(read: SiteSummaryZoningRead | null, sources: SiteSummaryInput["sources"]): SiteSummaryBlock {
  const basis = read?.controlBasis;
  const title = read?.parcelId ? `Zoning fit: ${read.parcelName} (${basis?.zoningDistrict ?? "district not set"})` : "Zoning fit";
  if (!read || !read.parcelId) {
    return { name: "zoning", title, state: "not_set", rows: [], notes: ["No parcel in the model: draw a parcel zone and state its zoning controls."] };
  }
  // Civil selects a parcel for its limits, but measures buildings and parking
  // across the whole model. Selecting an id does not allocate those quantities.
  if (!basis || basis.parcelCount !== 1 || !basis.hasParcelArea) {
    const reason = basis && basis.parcelCount > 1
      ? "Multiple parcels share the model. Zoning comparisons need quantities assigned to this parcel."
      : "Parcel area or stated control information is unavailable.";
    return { name: "zoning", title, state: "not_set", rows: [], notes: [reason] };
  }
  const { imperviousBreakdown: imp, openSpace: os, parking: pk, setbacks: sb } = read;
  const hasFloors = read.totalGfaSqFt > 0;
  const inParcel = basis.parkingWithinParcel;
  const outside = hasFloors && !basis.floorsWithinParcel;
  const parkingKnown = inParcel && (!outside || basis.parkingRatioPer1000Sf === 0) && basis.parkingRatioPer1000Sf !== null && (hasFloors || basis.parkingRatioPer1000Sf === 0);
  // A missing zoning ratio does not change the number of stalls drawn.
  const adaKnown = inParcel && pk.providedTotal > 0;
  const setbackParts = [["front", sb.frontFt], ["side", sb.sideFt], ["rear", sb.rearFt]].filter((p): p is [string, number] => typeof p[1] === "number");
  const crossing = sb.encroachments.length;
  const rows: SiteSummaryRow[] = [
    control("far", "Floor area ratio", basis.maxFar === null ? null : `max ${num(basis.maxFar, 2)}`,
      hasFloors ? num(read.providedFar, 2) : "No floors drawn", hasFloors ? read.passFar : null, sources, outside),
    control("impervious", "Impervious coverage", basis.maxImperviousPct === null ? null : `max ${pct(basis.maxImperviousPct)}`, pct(imp.imperviousPct), imp.passImpervious, sources, outside || !inParcel || !basis.coverageWithinParcel || basis.imperviousExceedsParcel),
    control("openSpace", "Open space", basis.minOpenSpacePct === null ? null : `min ${pct(basis.minOpenSpacePct)}`, pct(os.openSpacePct), os.passOpenSpace, sources, basis.openSpaceAreaConflict),
    control("parking", "Parking stalls", parkingKnown ? `${num(pk.requiredTotal)} required` : null,
      inParcel ? `${num(pk.providedTotal)} provided` : "Not verified for this parcel", pk.passParking, sources),
    control("ada", "Accessible stalls", adaKnown ? `${num(pk.requiredAda)} (${num(pk.requiredAdaVan)} van) required` : null,
      inParcel ? `${num(pk.providedAda)} (${num(pk.providedAdaVan)} van) provided` : "Not verified for this parcel", pk.passAda, sources),
    control("setbacks", "Setbacks", setbackParts.length ? setbackParts.map(([side, ft]) => `${side} ${num(ft)} ft`).join(", ") : null,
      !basis.setbacksChecked ? "Not checked" : crossing === 0 ? "no footprint crosses" : `${num(crossing)} footprint${crossing === 1 ? "" : "s"} cross`,
      basis.setbacksChecked ? sb.passSetbacks : null, sources, outside),
    control("easements", "Easements", read.easements.length ? `${num(read.easements.length)} drawn` : null,
      !basis.easementsChecked ? "Not checked" : read.passEasements ? "no footprint overlaps" : "a footprint overlaps",
      basis.easementsChecked ? read.passEasements : null, sources, outside),
  ];
  if (basis.incompleteFloorArea) {
    // ADA reads the parking inventory independently. Keep violations that
    // can already be established from the remaining measurements.
    for (const [index, row] of rows.entries()) {
      if (row.key === "ada" || row.result === "does_not_meet") continue;
      rows[index] = { ...row, result: null, value: "Incomplete building geometry", state: row.limit === null ? "not_set" : "unverified" };
    }
  }
  const notes: string[] = [];
  const missing = rows.filter((r) => r.state === "not_set").map((r) => r.label);
  if (missing.length) notes.push(`Missing limits or geometry for ${missing.join(", ")}.`);
  if (adaKnown) notes.push("Accessible count assumes one general parking facility. Check each lot or garage separately and verify special uses.");
  if (!basis.incompleteFloorArea && parkingKnown && pk.adaAtParkingTarget) {
    const target = pk.adaAtParkingTarget;
    notes.push(`Planning for ${num(pk.requiredTotal)} stalls in one facility would require ${num(target.ada)} accessible stalls including ${num(target.van)} van.`);
  }
  if (outside) notes.push("Floor area extends outside this parcel or has no verified boundary. Check the scope before using floor totals.");
  if (!inParcel) notes.push("A parking bay has no usable outline or extends outside this parcel. Check its location before comparing parking or coverage.");
  if (basis.imperviousExceedsParcel) notes.push(`Impervious areas sum to ${pct(imp.imperviousPct)} of the parcel. Check overlaps and boundaries before comparing coverage.`);
  if (basis.openSpaceAreaConflict) notes.push("Open space cannot be verified from the area totals. Check overlaps and boundaries.");
  const unverified = rows.filter((r) => r.state === "unverified" && r.result !== null).map((r) => r.label);
  if (unverified.length) notes.push(`Not checked against the code: ${unverified.join(", ")}.`);
  return { name: "zoning", title, state: blockState(rows), rows, notes };
}

function yieldBlock(read: SiteSummaryZoningRead | null, pf: ProFormaReport | null, wholeModel: boolean): SiteSummaryBlock {
  const gfa = read ? read.totalGfaSqFt : 0;
  const rows: SiteSummaryRow[] = [
    read?.controlBasis?.incompleteFloorArea
      ? { key: "gross_area", label: "Gross floor area", limit: null, value: "Incomplete building geometry", result: null, source: "Model floor slabs or room and space areas", state: "unverified" }
      : gfa > 0
      ? { key: "gross_area", label: "Gross floor area", limit: null, value: `${num(gfa)} sf`, result: null, source: "Model floor slabs or room and space areas", state: "computed" }
      : { key: "gross_area", label: "Gross floor area", limit: null, value: "Not set: no floors drawn", result: null, source: "Model floor slabs or room and space areas", state: "not_set" },
  ];
  if (pf) {
    const unitSources = pf.sources.filter((s) => s.quantity === "units");
    const fromInput = unitSources.some((s) => s.source === "input" || s.source === "input_allocated");
    const fromModel = unitSources.some((s) => s.source === "model");
    rows.push(fromInput || fromModel
      ? {
          key: "units", label: "Dwelling units", limit: null, value: num(pf.total.units), result: null,
          source: fromInput ? "Pro forma: rooms drawn as units, else the party's own assumptions" : "Pro forma: rooms drawn as units", state: "computed",
        }
      : { key: "units", label: "Dwelling units", limit: null, value: "Not set: no units drawn or assumed", result: null, source: "Pro forma unit count", state: "not_set" });
  } else {
    rows.push({ key: "units", label: "Dwelling units", limit: null, value: "Not set: no pro forma given", result: null, source: "Pro forma unit count", state: "not_set" });
  }
  const stalls = read ? read.parking.providedTotal : null;
  rows.push(stalls !== null
    ? { key: "stalls", label: "Parking stalls", limit: null, value: num(stalls), result: null, source: "Parking bays drawn on the site", state: "computed" }
    : { key: "stalls", label: "Parking stalls", limit: null, value: "Not set: no site read", result: null, source: "Parking bays drawn on the site", state: "not_set" });
  return { name: "yield", title: wholeModel ? "Yield (whole model)" : "Yield", state: blockState(rows), rows, notes: [] };
}

function costBlock(pf: ProFormaReport | null, showAmounts: boolean, wholeModel: boolean): SiteSummaryBlock {
  const title = wholeModel ? "Cost (whole model)" : "Cost";
  const source = "Pro forma from the party's own assumptions, not stored in the model";
  const labels = [["tdc", "Total development cost"], ["yield_on_cost", "Yield on cost"], ["residual_land", "Residual land value"]] as const;
  if (!pf) {
    const rows = labels.map(([key, label]): SiteSummaryRow => ({ key, label, limit: null, value: "Not set: no pro forma given", result: null, source, state: "not_set" }));
    return { name: "cost", title, state: "not_set", rows, notes: ["Give the script a pro forma to fill this block."] };
  }
  const t = pf.total;
  const figures: Readonly<Record<(typeof labels)[number][0], string | null>> = {
    tdc: formatMoney(t.totalDevelopmentCost),
    yield_on_cost: t.yieldOnCost === null ? null : `${num(t.yieldOnCost * 100, 2)}%`,
    residual_land: formatMoney(t.residualLandValue),
  };
  const rows = labels.map(([key, label]): SiteSummaryRow => {
    if (!showAmounts) return { key, label, limit: null, value: "Withheld", result: null, source, state: "withheld" };
    const figure = figures[key];
    if (figure === null) return { key, label, limit: null, value: "Not set: total development cost is zero", result: null, source, state: "not_set" };
    return { key, label, limit: null, value: figure, result: null, source, state: "computed" };
  });
  const notes: string[] = [];
  if (!showAmounts) notes.push("Amounts are withheld from the printed page. The script that ran the pro forma holds them.");
  if (pf.warnings.length) notes.push(`The pro forma has ${num(pf.warnings.length)} warning${pf.warnings.length === 1 ? "" : "s"}; see its report.`);
  return { name: "cost", title, state: blockState(rows), rows, notes };
}

function carbonBlock(): SiteSummaryBlock {
  return {
    name: "carbon", title: "Embodied carbon", state: "not_estimated",
    rows: [{ key: "a1_a3", label: "Embodied carbon, A1 to A3", limit: null, value: "Not estimated", result: null, source: "No embodied-carbon read exists yet", state: "not_estimated" }],
    notes: [],
  };
}

/** Lines up the four blocks from reads that already exist. Pure: reads only its input. */
export function siteSummary(input: SiteSummaryInput): SiteSummary {
  const read = input.zoning;
  const pf = input.proForma ?? null;
  const wholeModel = !!read && (read.controlBasis?.parcelCount !== 1 || !read.controlBasis.parkingWithinParcel || !read.controlBasis.floorsWithinParcel);
  const footer = [
    "No verdict. Go or no-go is the reader's call: this page lines up the facts.",
    `Figures read at model revision ${input.basis.revision}. Run the script again after a change to refresh them.`,
    "Print Proof (documents.proofSheet) gives this page's print hash, so a printed copy can be matched to its model.",
  ];
  return {
    schema: "site-summary/1",
    basis: { modelId: input.basis.modelId, revision: input.basis.revision },
    parcel: read?.parcelId ? { id: read.parcelId, name: read.parcelName, district: read.controlBasis?.zoningDistrict ?? "" } : null,
    blocks: [
      zoningBlock(read, input.sources),
      yieldBlock(read, pf, wholeModel),
      costBlock(pf, input.showAmounts === true, wholeModel),
      carbonBlock(),
    ],
    footer,
  };
}

const STATE_WORD: Readonly<Record<SiteSummaryState, string>> = {
  computed: "COMPUTED", not_set: "NOT SET", unverified: "UNVERIFIED", withheld: "WITHHELD", not_estimated: "NOT ESTIMATED",
};
const RESULT_WORD = { meets: "meets", does_not_meet: "DOES NOT MEET" } as const;

/** The printed lines of one block: its heading, a column header and one line per row, then its notes. */
export function siteSummaryBlockLines(block: SiteSummaryBlock, index: number): readonly { readonly text: string; readonly bold: boolean }[] {
  const zoning = block.name === "zoning";
  const header = zoning ? "CONTROL   /   LIMIT   /   PROVIDED   /   RESULT   /   SOURCE   /   STATE" : "FIGURE   /   VALUE   /   SOURCE   /   STATE";
  const rowText = (r: SiteSummaryRow) => zoning
    ? [r.label, r.limit ?? "no limit set", r.value, r.result ? RESULT_WORD[r.result] : "no result", r.source, STATE_WORD[r.state]].join("   /   ")
    : [r.label, r.value, r.source, STATE_WORD[r.state]].join("   /   ");
  return [
    { text: `${index + 1}   ${drawingCaps(block.title)}   [${STATE_WORD[block.state]}]`, bold: true },
    ...(block.rows.length ? [{ text: header, bold: true }, ...block.rows.map((r) => ({ text: rowText(r), bold: false }))] : []),
    ...block.notes.map((n) => ({ text: n, bold: false })),
  ];
}

/** Sheet layout: left edge, text width, first block's top and text sizes, in sheet millimetres. */
const LEFT = 45;
const WIDTH = 700;
const BODY = 3.5;
const GAP = 10;

/**
 * The text notes that print a summary on a sheet, one per block plus a title and a footer, stacked down the page.
 * `idPrefix` keeps the note ids unique when more than one summary is drawn.
 */
export function siteSummaryNoteCommands(summary: SiteSummary, sheetId: string, idPrefix: string): readonly Command[] {
  const notes: Command[] = [];
  // Both the script and Showcase create a sheet with the default title block.
  const area = sheetDrawingArea({});
  let y = 42;
  function note(id: string, size: number, lines: readonly { readonly text: string; readonly bold: boolean }[]): void {
    if (lines.some((line) => line.text.length > NOTE_LIMITS.maxRunChars)) throw new RangeError("A site summary row is too long. Shorten the text.");
    const paragraphs = lines.map((p) => ({ runs: [{ text: p.text, bold: p.bold }] }));
    const problem = noteContentProblem(paragraphs);
    if (problem) throw new RangeError(problem);
    const { height } = layoutNote(paragraphs, { width: WIDTH, height: null, size });
    if (LEFT < area.min.x || LEFT + WIDTH > area.max.x || y < area.min.y || y + height > area.max.y) {
      throw new RangeError("The site summary does not fit on one sheet. Shorten the parcel name or source citations.");
    }
    notes.push({
      type: "create_text_note", itemId: `${idPrefix}-${id}`, ownerId: sheetId, at: { x: LEFT, y }, width: WIDTH,
      textSize: size, paragraphs,
    });
    y += height + GAP;
  }
  const parcel = summary.parcel ? `${drawingCaps(summary.parcel.name)}   /   SITE SUMMARY` : "SITE SUMMARY";
  note("title", 6, [{ text: parcel, bold: true }]);
  note("scope", BODY, [{ text: "Zoning fit, yield, cost and carbon on one page, each figure with its source and state. A block with missing, unverified or withheld inputs says so in words, not with a number.", bold: false }]);
  summary.blocks.forEach((block, i) => note(block.name, BODY, siteSummaryBlockLines(block, i)));
  note("footer", BODY, summary.footer.map((text, i) => ({ text, bold: i === 0 })));
  return notes;
}
