import { elementsOfKind, unitSystemOf, type ModelState, type Zone } from "@permitzip/bim-kernel";
import type { CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import { SITE_LAYOUT_CLASS } from "./site-layout";
import { isZoneOfCivilClass } from "./site-zoning";
import { evaluateUncheckedSiteYield, type SiteYieldInput, type SiteYieldResult, type UncheckedSiteYieldInput } from "./site-yield";

/**
 * The site yield study as a live calculation sheet (`CALC_SHEET_POINT`), so a
 * sheet prints the study as the model holds it now. The block's subject is
 * the parcel; its options are the study's stated controls and assumptions,
 * flat (block options are flat). Each time the sheet draws or prints, the
 * template re-reads the parcel and its setback zone and works the same read
 * `civil.yieldStudy` runs: edit the parcel, its stored FAR or the setback
 * envelope, or undo that edit, and the sheet follows. Nothing is cached.
 */

export const SITE_YIELD_SHEET_ID = "civil.site_yield_study";

const MM_PER_FT = 304.8;
const MM2_PER_FT2 = MM_PER_FT * MM_PER_FT;

/** The flat block options a yield study sheet stores. */
export type SiteYieldSheetOptions = Readonly<Record<string, string | number | boolean>>;

/** A study's input as a sheet block's subject and flat options (`documents.placeCalcBlock`). */
export function siteYieldSheetOptions(input: SiteYieldInput): { readonly subjectId: string; readonly options: SiteYieldSheetOptions } {
  const o: Record<string, string | number | boolean> = { display: input.display };
  if (input.buildableZoneId !== undefined) o.buildableZoneId = input.buildableZoneId;
  if (input.basis !== undefined) o.basis = input.basis;
  const c = input.controls ?? {};
  if (c.maxHeightMm) {
    o.maxHeightMm = c.maxHeightMm.value;
    o.maxHeightSource = c.maxHeightMm.source;
    if (c.maxHeightMm.verified !== undefined) o.maxHeightVerified = c.maxHeightMm.verified;
  }
  if (c.maxFar) {
    if ("fromParcel" in c.maxFar) o.maxFar = "parcel";
    else if ("none" in c.maxFar) o.maxFar = "none";
    else o.maxFar = c.maxFar.value;
    if (c.maxFar.source !== undefined) o.maxFarSource = c.maxFar.source;
    if (c.maxFar.verified !== undefined) o.maxFarVerified = c.maxFar.verified;
  }
  if (c.maxCoveragePct) {
    o.maxCoveragePct = "none" in c.maxCoveragePct ? "none" : c.maxCoveragePct.value;
    o.maxCoverageSource = c.maxCoveragePct.source;
    if (c.maxCoveragePct.verified !== undefined) o.maxCoverageVerified = c.maxCoveragePct.verified;
  }
  if (input.floorToFloor?.groundMm !== undefined) o.groundMm = input.floorToFloor.groundMm;
  if (input.floorToFloor?.typicalMm !== undefined) o.typicalMm = input.floorToFloor.typicalMm;
  if (input.efficiency !== undefined) o.efficiency = input.efficiency;
  if (input.unitSizeMm2 !== undefined) o.unitSizeMm2 = input.unitSizeMm2;
  if (input.parkingPerUnit !== undefined) o.parkingPerUnit = input.parkingPerUnit;
  return { subjectId: input.parcelId, options: o };
}

/**
 * The study's input back from a block's subject and options. A value of the
 * wrong type is passed on as it is, so the read refuses it by name; an absent
 * one stays absent, so the study reports it missing instead of assuming it.
 */
export function siteYieldInputFromSheet(subjectId: string, options: Readonly<Record<string, unknown>> = {}): UncheckedSiteYieldInput & { readonly controls: Readonly<Record<string, unknown>> } {
  const has = (key: string) => options[key] !== undefined;
  const v = (key: string) => options[key];
  const verified = (key: string) => (has(key) ? { verified: v(key) } : {});
  const controls: Record<string, unknown> = {};
  if (has("maxHeightMm") || has("maxHeightSource")) controls.maxHeightMm = { value: v("maxHeightMm"), source: v("maxHeightSource"), ...verified("maxHeightVerified") };
  if (has("maxFar")) {
    const far = options.maxFar;
    controls.maxFar = far === "parcel"
      ? { fromParcel: true, ...(has("maxFarSource") ? { source: v("maxFarSource") } : {}), ...verified("maxFarVerified") }
      : far === "none"
        ? { none: true, source: v("maxFarSource"), ...verified("maxFarVerified") }
        : { value: far, source: v("maxFarSource"), ...verified("maxFarVerified") };
  }
  if (has("maxCoveragePct")) {
    controls.maxCoveragePct = options.maxCoveragePct === "none"
      ? { none: true, source: v("maxCoverageSource"), ...verified("maxCoverageVerified") }
      : { value: v("maxCoveragePct"), source: v("maxCoverageSource"), ...verified("maxCoverageVerified") };
  }
  const floorToFloor = { ...(has("groundMm") ? { groundMm: v("groundMm") } : {}), ...(has("typicalMm") ? { typicalMm: v("typicalMm") } : {}) };
  return {
    parcelId: subjectId,
    display: v("display"),
    ...(has("buildableZoneId") ? { buildableZoneId: v("buildableZoneId") } : {}),
    ...(has("basis") ? { basis: v("basis") } : {}),
    controls,
    floorToFloor,
    ...(has("efficiency") ? { efficiency: v("efficiency") } : {}),
    ...(has("unitSizeMm2") ? { unitSizeMm2: v("unitSizeMm2") } : {}),
    ...(has("parkingPerUnit") ? { parkingPerUnit: v("parkingPerUnit") } : {}),
  };
}

/** The words the sheet prints for a study's state. */
export function siteYieldStateWords(study: Pick<SiteYieldResult, "state" | "missing">): string {
  if (study.state === "computed") return "COMPUTED";
  return study.missing.length > 0 ? "NOT CHECKED (MISSING INPUT)" : "NOT CHECKED (UNVERIFIED)";
}

/** "5 (15 ft ground + …)" → "15 ft ground + …": the working without the figure the Value column already prints. Null when the step is only its figure. */
function working(value: string): string | null {
  const open = value.indexOf("(");
  return open >= 0 && value.endsWith(")") ? value.slice(open + 1, -1) : /^[\d,.]+ (sf|m²)$/.test(value) ? null : value;
}

/** The sheet spec for a worked study (exported for tests and the Showcase). */
export function siteYieldSheetSpec(study: SiteYieldResult): CalcSheetSpec {
  const metric = study.display === "metric";
  const areaUnit = metric ? "m²" : "sf";
  // Whole square feet or square metres, as the read's steps print them.
  const area = (mm2: number | null) => (mm2 === null ? Number.NaN : Math.round(mm2 / (metric ? 1e6 : MM2_PER_FT2)));
  const count = (n: number | null) => (n === null ? Number.NaN : n);
  const figures: Readonly<Record<string, { readonly key: string; readonly value: number; readonly unit: string }>> = {
    "Parcel area": { key: "parcel_area", value: area(study.parcelAreaMm2), unit: areaUnit },
    "Buildable footprint": { key: "buildable_footprint", value: area(study.buildableFootprintMm2), unit: areaUnit },
    "Storeys under the height cap": { key: "storeys", value: count(study.storeys), unit: "storeys" },
    "Gross area per storey": { key: "area_per_storey", value: area(study.footprintPerStoreyMm2), unit: areaUnit },
    "Envelope gross area": { key: "envelope_gross", value: area(study.envelopeGrossMm2), unit: areaUnit },
    "FAR cap": { key: "far_cap", value: area(study.farCapMm2), unit: areaUnit },
    "Gross floor area": { key: "gross_area", value: area(study.grossAreaMm2), unit: areaUnit },
    "Net area": { key: "net_area", value: area(study.netAreaMm2), unit: areaUnit },
    Units: { key: "units", value: count(study.units), unit: "units" },
    "Parking stalls": { key: "stalls", value: count(study.stalls), unit: "stalls" },
  };
  const inputs: CalcSheetInput[] = study.steps.flatMap((step) => {
    const f = figures[step.label];
    if (!f) return [];
    return [{ key: f.key, label: step.label, unit: f.unit, bind: { from: "typed", value: f.value }, basis: [working(step.value), step.source].filter((t) => t !== null && t !== "").join(" / ") }];
  });
  // With an input missing the read stops after the parcel's two areas: units are still a row, printed as "—".
  if (!inputs.some((i) => i.key === "units")) inputs.push({ key: "units", label: "Units", unit: "units", bind: { from: "typed", value: Number.NaN }, basis: "not worked: an input is missing" });
  const binding = (study.binding ?? []).map((b) => b.toUpperCase()).join(" + ");
  const resultRows: string[][] = [
    ...(study.bindingMessage ? [["Binding control", `${binding}: ${study.bindingMessage}`]] : []),
    ["Result", siteYieldStateWords(study)],
    ...study.reasons.map((r) => ["Why", r]),
  ];
  return {
    template: SITE_YIELD_SHEET_ID,
    title: `Site yield study: ${study.parcelName ?? study.parcelId}`,
    inputs,
    lookups: [],
    steps: [],
    checks: [],
    citations: [],
    sections: [
      ...(study.controls.length > 0
        ? [{ title: "Controls", headers: ["Control", "Value", "Source", "Checked"], rows: study.controls.map((c) => [c.label, c.value, c.source, c.verified ? "verified" : "UNVERIFIED"]) }]
        : []),
      { title: "Result", headers: ["Line", "Detail"], rows: resultRows },
    ],
    result: { key: "units", label: "Units" },
  };
}

export const SITE_YIELD_SHEET: CalcSheetTemplateRow = {
  id: SITE_YIELD_SHEET_ID,
  label: "Site yield study",
  discipline: "civil",
  subjectKinds: ["zone"],
  build(model: ModelState, request) {
    if (!request.subjectId) return { refused: "Pick the parcel (a civil.parcel zone) this yield study is for." };
    // Live sheets can follow a unit switch. Preserve explicit display choices on saved blocks.
    const options = request.options?.display === "model" ? { ...request.options, display: unitSystemOf(model) } : request.options;
    const study = evaluateUncheckedSiteYield(model, siteYieldInputFromSheet(request.subjectId, options), { complete: true, holdsAll: () => true });
    if ("refused" in study) return { refused: `Site yield study: ${study.refused}` };
    if (study.state === "blocked") return { refused: `Site yield study: ${study.reasons.join(" ")}` };
    return siteYieldSheetSpec(study);
  },
};

/** A yield sheet on a parcel also reads every setback zone (the buildable footprint is the one inside the parcel). */
export const PARCEL_YIELD_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: "civil.parcel_yield",
  collect(elements, id, out) {
    const el = elements[id];
    if (el?.kind !== "zone" || !isZoneOfCivilClass(el, SITE_LAYOUT_CLASS.parcel)) return false;
    out.add(el.id);
    for (const z of elementsOfKind(elements, "zone") as Iterable<Zone>) if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.setback)) out.add(z.id);
    return true;
  },
};
