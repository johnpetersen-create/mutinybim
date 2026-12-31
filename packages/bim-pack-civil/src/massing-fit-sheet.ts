import { asElementId, unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { evaluateUncheckedMassingFit, type MassingFitInput, type MassingFitResult, type UncheckedMassingFitInput } from "./massing-fit";
import { SITE_LAYOUT_CLASS } from "./site-layout";
import { siteYieldInputFromSheet, siteYieldSheetOptions } from "./site-yield-sheet";
import { isZoneOfCivilClass } from "./site-zoning";

/**
 * The massing fit as a live calculation sheet (`CALC_SHEET_POINT`): one
 * massing option, the slabs in a group, checked against its parcel's zoning
 * envelope each time the sheet draws or prints. The block's subject is the
 * group; its options are the parcel and the stated controls, flat, in the
 * same keys a site yield block uses. Nothing is cached: move, add, delete or
 * re-level a floor of the option, edit the parcel or its setback zone, or undo
 * that edit, and the sheet follows.
 */

export const MASSING_FIT_SHEET_ID = "civil.massing_fit";

const MM_PER_FT = 304.8;
const MM2_PER_FT2 = MM_PER_FT * MM_PER_FT;

/** A fit's input as a sheet block's subject (the group) and flat options. */
export function massingFitSheetOptions(input: MassingFitInput): { readonly subjectId: string; readonly options: Readonly<Record<string, string | number | boolean>> } {
  const { options } = siteYieldSheetOptions({
    parcelId: input.parcelId, display: input.display,
    ...(input.buildableZoneId !== undefined ? { buildableZoneId: input.buildableZoneId } : {}),
    ...(input.envelope !== undefined ? { envelope: input.envelope } : {}),
    ...(input.controls !== undefined ? { controls: input.controls } : {}),
  });
  return {
    subjectId: input.groupId,
    options: { ...options, parcelId: input.parcelId, ...(input.targetGrossMm2 !== undefined ? { targetGrossMm2: input.targetGrossMm2 } : {}) },
  };
}

/** The fit's input back from a block. A value of the wrong type passes through, so the read refuses it by name. */
export function massingFitInputFromSheet(subjectId: string, options: Readonly<Record<string, unknown>> = {}): UncheckedMassingFitInput {
  const parcelId = options.parcelId as string;
  const y = siteYieldInputFromSheet(parcelId, options);
  return {
    parcelId, groupId: subjectId, display: y.display,
    ...(y.buildableZoneId !== undefined ? { buildableZoneId: y.buildableZoneId } : {}),
    ...(y.envelope !== undefined ? { envelope: y.envelope } : {}),
    ...(Object.keys(y.controls).length > 0 ? { controls: y.controls } : {}),
    ...(options.targetGrossMm2 !== undefined ? { targetGrossMm2: options.targetGrossMm2 } : {}),
  };
}

/** The words the sheet prints for the fit. */
export function massingFitWords(fit: Pick<MassingFitResult, "envelope" | "state">): string {
  const head = fit.envelope === "inside" ? "INSIDE THE ENVELOPE" : fit.envelope === "outside" ? "OUTSIDE THE ENVELOPE" : "ENVELOPE FIT UNKNOWN";
  return fit.state === "checked" ? head : `${head} (NOT CHECKED)`;
}

/** The sheet spec for a worked fit (exported for tests and the Showcase). */
export function massingFitSheetSpec(model: ModelState, fit: MassingFitResult): CalcSheetSpec {
  const metric = fit.display === "metric";
  const areaUnit = metric ? "m²" : "sf";
  const lengthUnit = metric ? "m" : "ft";
  const area = (mm2: number | null) => (mm2 === null ? Number.NaN : Math.round(mm2 / (metric ? 1e6 : MM2_PER_FT2)));
  const length = (mm: number | null) => (mm === null ? Number.NaN : Math.round((mm / (metric ? 1000 : MM_PER_FT)) * 10) / 10);
  const inputs: CalcSheetInput[] = [
    { key: "storeys", label: "Storeys", unit: "storeys", bind: { from: "typed", value: fit.storeys ?? Number.NaN }, basis: `Floor slabs in ${fit.groupName ?? fit.groupId}, by floor height` },
    { key: "height", label: "Height", unit: lengthUnit, bind: { from: "typed", value: length(fit.heightMm) }, basis: "Top of the lowest floor to the top of the highest slab" },
    { key: "footprint", label: "Footprint", unit: areaUnit, bind: { from: "typed", value: area(fit.footprintMm2) }, basis: "Every floor's outline in plan, joined" },
    { key: "gross_area", label: "Gross floor area", unit: areaUnit, bind: { from: "typed", value: area(fit.grossAreaMm2) }, basis: "Sum of the floor slabs' areas (roof not counted)" },
    ...(fit.target ? [
      { key: "target", label: "Target gross area", unit: areaUnit, bind: { from: "typed" as const, value: area(fit.target.areaMm2) }, basis: "Stated with the option" },
      { key: "target_difference", label: "Over (+) or short (−) of target", unit: areaUnit, bind: { from: "typed" as const, value: area(fit.target.differenceMm2) }, basis: fit.target.met === null ? "not worked: a floor can't be read" : fit.target.met ? "target met" : "short of target" },
    ] : []),
  ];
  const resultRows: string[][] = [
    ["Envelope", massingFitWords(fit)],
    ...fit.breaches.map((b) => [`Breach: ${b.control}`, b.message]),
    ...fit.reasons.map((r) => ["Why", r]),
  ];
  const levelIds = [...fit.floorIds, ...fit.roofIds].flatMap((id) => {
    const el = model.elements[id];
    return el?.kind === "slab" && el.placement?.kind === "area" ? [el.placement.levelId] : [];
  });
  return {
    template: MASSING_FIT_SHEET_ID,
    title: `Massing fit: ${fit.groupName ?? fit.groupId} on ${fit.parcelName ?? fit.parcelId}`,
    inputs,
    lookups: [],
    steps: [],
    checks: [],
    citations: [],
    sections: [
      { title: "Envelope checks", headers: ["Check", "Option", "Limit", "Result", "Source"], rows: fit.checks.map((c) => [c.label, c.value, c.limit, c.result.toUpperCase() + (c.verified || c.result === "unknown" ? "" : " (UNVERIFIED)"), c.source]) },
      ...(fit.byUse.length > 0 ? [{ title: "Floor area by use", headers: ["Use", "Floors", "Area"], rows: fit.byUse.map((u) => [u.use, String(u.floors), `${area(u.areaMm2).toLocaleString("en-US")} ${areaUnit}`]) }] : []),
      { title: "Result", headers: ["Line", "Detail"], rows: resultRows },
    ],
    result: { key: "gross_area", label: "Gross floor area" },
    // Every slab the fit measured or named, their levels, the parcel and its setback zone: an edit or its undo redraws.
    reads: [...new Set<string>([fit.groupId, fit.parcelId, ...(fit.buildableZoneId ? [fit.buildableZoneId] : []), ...fit.floorIds, ...fit.roofIds, ...fit.unreadable.map((u) => u.id), ...levelIds])].map(asElementId),
  };
}

export const MASSING_FIT_SHEET: CalcSheetTemplateRow = {
  id: MASSING_FIT_SHEET_ID,
  label: "Massing fit in the zoning envelope",
  discipline: "civil",
  subjectKinds: ["organization"],
  // A slab joining the group, a new parcel or setback zone, or a level, can change the fit after it was drawn.
  additionalReads(_model, request) {
    const groupId = request.subjectId;
    const parcelId = request.options?.parcelId;
    return (el) => el.id === parcelId || el.kind === "level"
      || (el.kind === "slab" && el.groupId === groupId)
      || (el.kind === "zone" && (isZoneOfCivilClass(el, SITE_LAYOUT_CLASS.parcel) || isZoneOfCivilClass(el, SITE_LAYOUT_CLASS.setback)));
  },
  build(model: ModelState, request) {
    if (!request.subjectId) return { refused: "Pick the group that holds the massing option." };
    if (typeof request.options?.parcelId !== "string") return { refused: "Massing fit: name the parcel (a civil.parcel zone) the option sits on." };
    const options = request.options.display === "model" ? { ...request.options, display: unitSystemOf(model) } : request.options;
    const fit = evaluateUncheckedMassingFit(model, massingFitInputFromSheet(request.subjectId, options), { complete: true, holdsAll: () => true });
    if ("refused" in fit) return { refused: `Massing fit: ${fit.refused}` };
    if (fit.state === "blocked") return { refused: `Massing fit: ${fit.reasons.join(" ")}` };
    return massingFitSheetSpec(model, fit);
  },
};
