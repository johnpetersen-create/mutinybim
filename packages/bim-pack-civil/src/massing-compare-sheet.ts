import { asElementId, unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { MASSING_SHEET_NOT_AVAILABLE, MAX_MASSING_OPTIONS, evaluateMassingComparison, worstBreachWords, type MassingCompareInput, type MassingCompareResult } from "./massing-compare";
import { SITE_LAYOUT_CLASS } from "./site-layout";
import { formatter } from "./site-yield";
import { siteYieldInputFromSheet, siteYieldSheetOptions } from "./site-yield-sheet";
import { isZoneOfCivilClass } from "./site-zoning";

/**
 * Massing options side by side as a live calculation sheet (`CALC_SHEET_POINT`):
 * one table, one row per option, each worked again from the option's slabs
 * every time the sheet draws or prints (`civil.massing_compare`). The block's
 * subject is the parcel; its options are the groups (`group1` … `group6`) and
 * the stated controls, flat, in the same keys a site yield block uses. Units
 * and cost read "not available" with the reason: they come from a script's
 * own pro forma assumptions, which a shared sheet does not store.
 */

export const MASSING_COMPARE_SHEET_ID = "civil.massing_compare";
/** The block option keys that hold the groups, in table order. */
export const MASSING_COMPARE_GROUP_KEYS = Array.from({ length: MAX_MASSING_OPTIONS }, (_, i) => `group${i + 1}`);

/** A comparison's input as a sheet block's subject (the parcel) and flat options. */
export function massingCompareSheetOptions(input: MassingCompareInput): { readonly subjectId: string; readonly options: Readonly<Record<string, string | number | boolean>> } {
  const { options } = siteYieldSheetOptions({
    parcelId: input.parcelId, display: input.display,
    ...(input.buildableZoneId !== undefined ? { buildableZoneId: input.buildableZoneId } : {}),
    ...(input.envelope !== undefined ? { envelope: input.envelope as NonNullable<Parameters<typeof siteYieldSheetOptions>[0]["envelope"]> } : {}),
    ...(input.controls !== undefined ? { controls: input.controls as NonNullable<Parameters<typeof siteYieldSheetOptions>[0]["controls"]> } : {}),
  });
  const groups = Object.fromEntries(input.groupIds.map((g, i) => [MASSING_COMPARE_GROUP_KEYS[i] ?? `group${i + 1}`, g]));
  return { subjectId: input.parcelId, options: { ...options, ...groups, ...(input.targetGrossMm2 !== undefined ? { targetGrossMm2: input.targetGrossMm2 } : {}) } };
}

/** The comparison's input back from a block. A value of the wrong type passes through, so the read refuses it by name. */
export function massingCompareInputFromSheet(subjectId: string, options: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, unknown>> {
  const y = siteYieldInputFromSheet(subjectId, options);
  return {
    parcelId: subjectId, display: y.display,
    groupIds: MASSING_COMPARE_GROUP_KEYS.flatMap((k) => (options[k] !== undefined ? [options[k]] : [])),
    ...(y.buildableZoneId !== undefined ? { buildableZoneId: y.buildableZoneId } : {}),
    ...(y.envelope !== undefined ? { envelope: y.envelope } : {}),
    ...(Object.keys(y.controls).length > 0 ? { controls: y.controls } : {}),
    ...(options.targetGrossMm2 !== undefined ? { targetGrossMm2: options.targetGrossMm2 } : {}),
  };
}

/** Pass or fail in the envelope, as the table prints it. */
export function envelopeWords(row: Pick<MassingCompareResult["rows"][number], "envelope" | "state">): string {
  if (row.state === "blocked") return "NOT READ";
  const head = row.envelope === "inside" ? "PASS" : row.envelope === "outside" ? "FAIL" : "UNKNOWN";
  return row.state === "checked" || row.envelope === "outside" ? head : `${head} (NOT CHECKED)`;
}

/** The sheet spec for a worked comparison (exported for tests and the Showcase). */
export function massingCompareSheetSpec(model: ModelState, cmp: MassingCompareResult): CalcSheetSpec {
  const fmt = formatter(cmp.display);
  const metric = cmp.display === "metric";
  const dash = "—";
  const name = (r: MassingCompareResult["rows"][number]) => r.groupName ?? r.groupId;
  // One column per option, one row per figure: up to six options stay readable in a block's width.
  const line = (label: string, cell: (r: MassingCompareResult["rows"][number]) => string) => [label, ...cmp.rows.map(cell)];
  const tableRows = [
    line("Gross floor area", (r) => (r.grossAreaMm2 === null ? dash : fmt.area(r.grossAreaMm2))),
    line("Storeys", (r) => (r.storeys === null ? dash : String(r.storeys))),
    line("Height", (r) => (r.heightMm === null ? dash : fmt.length(r.heightMm))),
    line("Lot coverage", (r) => (r.coveragePct === null ? dash : `${fmt.ratio(Math.round(r.coveragePct * 10) / 10)}%`)),
    line("Envelope", envelopeWords),
    line("Worst breach", (r) => worstBreachWords(r, cmp.display)),
    line("Units", () => "not available"),
    line("Cost", () => "not available"),
  ];
  const breachRows = cmp.rows.flatMap((r) => r.fit.breaches.map((b) => [name(r), b.control, b.message]));
  const whyRows = cmp.rows.flatMap((r) => r.reasons.map((reason) => [name(r), reason]));
  const levelIds = cmp.rows.flatMap((r) => [...r.fit.floorIds, ...r.fit.roofIds]).flatMap((id) => {
    const el = model.elements[id];
    return el?.kind === "slab" && el.placement?.kind === "area" ? [el.placement.levelId] : [];
  });
  const areaUnit = metric ? "m²" : "sf";
  const parcelArea = cmp.parcelAreaMm2 === null ? Number.NaN : Math.round(cmp.parcelAreaMm2 / (metric ? 1e6 : 304.8 * 304.8));
  const target = cmp.rows[0]?.target ?? null;
  return {
    template: MASSING_COMPARE_SHEET_ID,
    title: `Massing options compared on ${cmp.parcelName ?? cmp.parcelId}`,
    inputs: [
      { key: "options", label: "Options compared", unit: "no.", bind: { from: "typed", value: cmp.rows.length }, basis: "Each a group of floor slabs, read again from its slabs" },
      { key: "parcel_area", label: "Parcel area", unit: areaUnit, bind: { from: "typed", value: parcelArea }, basis: "The parcel's outline; lot coverage is each footprint over it" },
      ...(target ? [{ key: "target", label: "Target gross area", unit: areaUnit, bind: { from: "typed" as const, value: Math.round(target.areaMm2 / (metric ? 1e6 : 304.8 * 304.8)) }, basis: "Stated with the comparison" }] : []),
    ],
    lookups: [],
    steps: [],
    checks: [],
    citations: [],
    sections: [
      {
        title: "Options side by side",
        headers: ["Option", ...cmp.rows.map(name)],
        rows: tableRows,
      },
      { title: "Not available, and why", headers: ["Column", "Why"], rows: [["Units", MASSING_SHEET_NOT_AVAILABLE], ["Cost", MASSING_SHEET_NOT_AVAILABLE]] },
      ...(breachRows.length > 0 ? [{ title: "Breaches", headers: ["Option", "Control", "By how much and where"], rows: breachRows }] : []),
      ...(whyRows.length > 0 ? [{ title: "Open checks", headers: ["Option", "Why"], rows: whyRows }] : []),
    ],
    result: { key: "options", label: "Options compared" },
    // Every slab, group, level and zone a row read: an edit to any of them, or its undo, redraws the table.
    reads: [...new Set<string>([
      cmp.parcelId,
      ...cmp.rows.flatMap((r) => [r.groupId, ...(r.fit.buildableZoneId ? [r.fit.buildableZoneId] : []), ...r.fit.floorIds, ...r.fit.roofIds, ...r.fit.unreadable.map((u) => u.id)]),
      ...levelIds,
    ])].map(asElementId),
  };
}

export const MASSING_COMPARE_SHEET: CalcSheetTemplateRow = {
  id: MASSING_COMPARE_SHEET_ID,
  label: "Massing options compared in the zoning envelope",
  discipline: "civil",
  subjectKinds: ["zone"],
  // A slab joining one of the groups, a new setback zone, or a level, can change a row after it was drawn.
  additionalReads(_model, request) {
    const groups = new Set(MASSING_COMPARE_GROUP_KEYS.map((k) => request.options?.[k]).filter((g): g is string => typeof g === "string"));
    return (el) => el.id === request.subjectId || el.kind === "level"
      || (el.kind === "slab" && typeof el.groupId === "string" && groups.has(el.groupId))
      || (el.kind === "zone" && (isZoneOfCivilClass(el, SITE_LAYOUT_CLASS.parcel) || isZoneOfCivilClass(el, SITE_LAYOUT_CLASS.setback)));
  },
  build(model: ModelState, request) {
    if (!request.subjectId) return { refused: "Pick the parcel (a civil.parcel zone) the massing options sit on." };
    const options = request.options?.display === "model" ? { ...request.options, display: unitSystemOf(model) } : request.options;
    const cmp = evaluateMassingComparison(model, massingCompareInputFromSheet(request.subjectId, options), { complete: true, holdsAll: () => true });
    if ("refused" in cmp) return { refused: `Massing options compared: ${cmp.refused}` };
    return massingCompareSheetSpec(model, cmp);
  },
};
