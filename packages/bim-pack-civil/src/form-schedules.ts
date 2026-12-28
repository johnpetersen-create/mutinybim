import {
  formScheduleSupport,
  type EvaluatedForm,
  type FormScheduleDef,
  type FormScheduleDefinition,
  type FormTemplate,
  type ModelState,
  type ScheduleSource,
  unitSystemOf,
} from "@permitzip/bim-kernel";
import { perFloorAreaText, siteAcresText, siteAreaText, siteRunText } from "./units-text";
import { evaluateEscPlan } from "./esc";
import { evaluateLandscaping } from "./landscaping";
import { SITE_LAYOUT_CLASS } from "./site-layout";
import { evaluateSiteStatistics, floorAreaIsPartial, type ZoningLimitKey } from "./site-zoning";
import { SITE_SAFETY_ZONE_SERIES_FORM, SITE_SAFETY_ZONES_FORM } from "./site-safety-form";

/**
 * Live model-backed form schedules for commercial site plan deliverables:
 * - `civil_site_statistics`: Site Statistics, Zoning, Impervious, Open Space & Parking Compliance (C-100)
 * - `civil_esc_takeoff`: Phased Erosion & Sediment Control (E&SC) Quantity Takeoff (C-103)
 * - `civil_landscape_compliance`: Landscape & Buffer Compliance Summary (C-104)
 * - `civil.site_safety_zones`: Site safety zones a tracking system loads (C-120)
 * - `civil.site_safety_zone_series`: The same zones period by period over the 4D schedule (C-129)
 *
 * Every cell evaluates live from the shared model on every redraw — never static text.
 */

const { listForm } = formScheduleSupport;

const CIVIL_SITE_SOURCE: ScheduleSource = {
  kind: "classes",
  classes: [
    SITE_LAYOUT_CLASS.parcel,
    SITE_LAYOUT_CLASS.parkingBay,
    SITE_LAYOUT_CLASS.pavementArea,
    SITE_LAYOUT_CLASS.openSpace,
    SITE_LAYOUT_CLASS.easement,
    SITE_LAYOUT_CLASS.setback,
    SITE_LAYOUT_CLASS.escLod,
    SITE_LAYOUT_CLASS.landscapeBed,
    SITE_LAYOUT_CLASS.plant,
  ],
  includeSubclasses: true,
};

// ── 1. Site Statistics & Zoning Compliance (C-100) ──────────────────────────

export const CIVIL_SITE_STATISTICS_TEMPLATE: FormTemplate = {
  name: "Site statistics & zoning compliance",
  title: "SITE STATISTICS & ZONING COMPLIANCE SUMMARY",
  header: { columns: 1, fields: [] },
  body: {
    layout: "rows",
    columns: [
      { heading: "PARAMETER", value: "{parameter}", align: "left" },
      { heading: "PROVIDED / CALC", value: "{provided}", align: "right" },
      { heading: "REQUIRED / LIMIT", value: "{required}", align: "right" },
      { heading: "STATUS", value: "{status}", align: "center" },
    ],
  },
  notes: [
    { mark: "1", text: "Computed live from parcel, building footprint, slabs, parking bays, and easements." },
    { mark: "2", text: "ADA §208.2 assumes one general lot. Check each facility. ITE 11th Ed. Preliminary." },
  ],
};

export function evaluateCivilSiteStatisticsForm(
  model: ModelState,
  def: FormScheduleDefinition,
): EvaluatedForm {
  const s = evaluateSiteStatistics(model);
  const units = unitSystemOf(model);
  const area = (sqFt: number) => siteAreaText(sqFt, units);
  const parcelIds = s.parcelId ? [s.parcelId] : [];
  // A limit nobody set is the calculation's own stand-in: say so, and never print PASS or FAIL against it.
  const isSet = (key: ZoningLimitKey) => s.limits.some((l) => l.key === key && l.source !== "built_in");
  const limit = (key: ZoningLimitKey, text: string) => (isSet(key) ? text : `${text} (built-in)`);
  const areaPass = floorAreaIsPartial(s) ? "INCOMPLETE" : "PASS";
  const against = (key: ZoningLimitKey, pass: boolean) => (!isSet(key) ? "LIMIT NOT SET" : pass ? areaPass : "FAIL");
  // These three are shares of the parcel, so without its area there is nothing to compare.
  const { controlBasis: basis, scope } = s;
  const ofParcel = (key: ZoningLimitKey, pass: boolean, measured: boolean) =>
    !s.parcelMeasured ? "NO PARCEL AREA" : !measured ? "CHECK SCOPE" : against(key, pass);
  const entries: ReadonlyArray<{
    readonly parameter: string;
    readonly provided: string;
    readonly required: string;
    readonly status: string;
    readonly ids: readonly string[];
  }> = [
    {
      parameter: `Parcel Area (${s.zoningDistrict || "zone not set"})`,
      provided: `${area(s.parcelAreaSqFt)} (${siteAcresText(s.parcelAreaAcres, units)})`,
      required: s.parcelNumber ? `PIN ${s.parcelNumber}` : "—",
      status: s.parcelAreaSqFt > 0 ? "INFO" : "MISSING",
      ids: parcelIds,
    },
    {
      parameter: "Building Footprint / Gross Floor Area",
      provided: `${area(s.buildingFootprintSqFt)} / ${area(s.totalGfaSqFt)} GFA`,
      required: "Live from model",
      status: floorAreaIsPartial(s) ? "INCOMPLETE" : "INFO",
      ids: parcelIds,
    },
    {
      parameter: "Floor Area Ratio (FAR)",
      provided: s.providedFar.toFixed(2),
      required: s.maxFar !== null ? limit("maxFar", `<= ${s.maxFar.toFixed(2)}`) : "No limit",
      status: ofParcel("maxFar", s.passFar, scope.far),
      ids: parcelIds,
    },
    {
      parameter: "Total Impervious Coverage",
      provided: `${area(s.imperviousBreakdown.totalImperviousSqFt)} (${s.imperviousBreakdown.imperviousPct.toFixed(1)}%)`,
      required: s.imperviousBreakdown.maxImperviousPct !== null ? limit("maxImperviousPct", `<= ${s.imperviousBreakdown.maxImperviousPct.toFixed(1)}%`) : "No limit",
      status: ofParcel("maxImperviousPct", s.imperviousBreakdown.passImpervious, scope.impervious),
      ids: parcelIds,
    },
    {
      parameter: "Qualifying Open Space",
      provided: `${area(s.openSpace.qualifyingOpenSpaceSqFt)} (${s.openSpace.openSpacePct.toFixed(1)}%)`,
      required: s.openSpace.minOpenSpacePct !== null ? limit("minOpenSpacePct", `>= ${s.openSpace.minOpenSpacePct.toFixed(1)}%`) : "No limit",
      status: ofParcel("minOpenSpacePct", s.openSpace.passOpenSpace, scope.openSpace),
      ids: parcelIds,
    },
    {
      parameter: "Off-Street Parking Stalls",
      provided: `${s.parking.providedTotal} stalls (${s.parking.providedStandard} std + ${s.parking.providedAda} ADA)`,
      required: limit("parkingRatioPer1000Sf", `>= ${s.parking.requiredTotal} (${perFloorAreaText(s.parking.ratioPer1000Sf, units)})`),
      status: scope.parking ? against("parkingRatioPer1000Sf", s.parking.passParking) : "CHECK SCOPE",
      ids: s.parking.bays.map((b) => b.id),
    },
    {
      parameter: "Accessible / Van-Accessible Stalls (ADA §208.2)",
      provided: `${s.parking.providedAda} ADA (${s.parking.providedAdaVan} Van)`,
      required: `>= ${s.parking.requiredAda} ADA (${s.parking.requiredAdaVan} Van)`,
      status: !scope.accessible ? "CHECK SCOPE" : s.parking.passAda ? "PASS" : "FAIL",
      ids: s.parking.bays.map((b) => b.id),
    },
    {
      parameter: "Setbacks & Easement Encroachments",
      provided: `${s.setbacks.encroachments.length} setback, ${s.easements.filter((e) => e.buildingConflictIds.length > 0).length} easement`,
      required: "0 encroachments",
      status: !s.setbacks.passSetbacks || !s.passEasements ? "FAIL" : basis.setbacksChecked && basis.easementsChecked ? areaPass : "CHECK SCOPE",
      ids: s.easements.map((e) => e.id),
    },
    {
      parameter: `ITE Trip Generation (LU ${s.iteTrips.code})`,
      provided: `${s.iteTrips.weekdayAdt} ADT · ${s.iteTrips.amPeakTotal} AM · ${s.iteTrips.pmPeakTotal} PM`,
      required: "ITE 11th Ed.",
      status: "INFO",
      ids: parcelIds,
    },
  ];
  return listForm(
    model,
    def,
    entries.map((row) => ({
      ids: [...row.ids],
      value: (path: string) =>
        path === "parameter"
          ? row.parameter
          : path === "provided"
            ? row.provided
            : path === "required"
              ? row.required
              : path === "status"
                ? row.status
                : "",
    })),
  );
}

// ── 2. Phased E&SC Quantity Takeoff (C-103) ─────────────────────────────────

export const CIVIL_ESC_TAKEOFF_TEMPLATE: FormTemplate = {
  name: "E&SC quantity takeoff",
  title: "PHASED E&SC QUANTITY TAKEOFF",
  header: { columns: 1, fields: [] },
  body: {
    layout: "rows",
    columns: [
      { heading: "CODE", value: "{code}", align: "center" },
      { heading: "E&SC CONTROL / MEASURE", value: "{practice}", align: "left" },
      { heading: "QUANTITY", value: "{quantity}", align: "right" },
      { heading: "UNIT", value: "{unit}", align: "center" },
      { heading: "NOTES / STATUS", value: "{status}", align: "center" },
    ],
  },
  notes: [
    { mark: "1", text: "Quantities computed live from E&SC LOD, linear feature lines, BMP parts, and seeding zones." },
    { mark: "2", text: "Phase 1 controls installed prior to clearing; Phase 2 permanent seeding applied at final grade." },
  ],
};

export function evaluateCivilEscTakeoffForm(
  model: ModelState,
  def: FormScheduleDefinition,
): EvaluatedForm {
  const esc = evaluateEscPlan(model);
  const rows = esc.rows.map((r) => {
    const qtyText =
      r.unit === "AC"
        ? r.quantity.toFixed(3)
        : r.unit === "EA"
          ? String(Math.round(r.quantity))
          : Math.round(r.quantity).toLocaleString();
    const status =
      r.code === "LOD"
        ? esc.lodAreaAcres >= 1.0
          ? "NPDES CGP REQ"
          : "< 1.0 AC"
        : r.code === "IP"
          ? esc.missingInletProtections.length === 0
            ? "ALL INLETS PROT."
            : `${esc.missingInletProtections.length} UNPROT.`
          : r.code === "SF" || r.code === "SSF"
            ? esc.perimeterControlDeficit
              ? "CHECK PERIM."
              : "PASS"
            : "ACTIVE";
    return {
      ids: [...r.elementIds],
      value: (path: string) =>
        path === "code"
          ? r.code
          : path === "practice"
            ? r.practice
            : path === "quantity"
              ? qtyText
              : path === "unit"
                ? r.unit
                : path === "status"
                  ? status
                  : "",
    };
  });
  return listForm(model, def, rows);
}

// ── 3. Landscape & Buffer Compliance Summary (C-104) ────────────────────────

export const CIVIL_LANDSCAPE_COMPLIANCE_TEMPLATE: FormTemplate = {
  name: "Landscape compliance summary",
  title: "LANDSCAPE & BUFFER COMPLIANCE SUMMARY",
  header: { columns: 1, fields: [] },
  body: {
    layout: "rows",
    columns: [
      { heading: "REQUIREMENT", value: "{requirement}", align: "left" },
      { heading: "PROVIDED / CALC", value: "{provided}", align: "right" },
      { heading: "MINIMUM REQUIRED", value: "{required}", align: "right" },
      { heading: "STATUS", value: "{status}", align: "center" },
    ],
  },
  notes: [
    { mark: "1", text: "Computed live from landscape bed zones, parking pavement areas, and placed plantings." },
    { mark: "2", text: "Verify species substitutions and caliper minimums per AHJ landscape ordinance." },
  ],
};

export function evaluateCivilLandscapeComplianceForm(
  model: ModelState,
  def: FormScheduleDefinition,
): EvaluatedForm {
  const ls = evaluateLandscaping(model);
  const units = unitSystemOf(model);
  const area = (sqFt: number) => siteAreaText(sqFt, units);
  const plantIds = ls.plantSchedule.flatMap((p) => p.elementIds);
  const entries: ReadonlyArray<{
    readonly requirement: string;
    readonly provided: string;
    readonly required: string;
    readonly status: string;
    readonly ids: readonly string[];
  }> = [
    {
      requirement: "Interior Parking Lot Landscaping",
      provided: `${area(ls.interiorBedAreaSqFt)} (${ls.interiorPct.toFixed(1)}%)`,
      required: `>= ${ls.minInteriorPct.toFixed(1)}% of ${area(ls.parkingPavedAreaSqFt)}`,
      status: ls.passInteriorArea ? "PASS" : "FAIL",
      ids: plantIds,
    },
    {
      requirement: "Peripheral Buffer Shade/Ornamental Trees",
      provided: `${ls.providedPeripheralTrees} trees`,
      required: `>= ${ls.requiredPeripheralTrees} (1 / ${siteRunText(ls.maxPeripheralLfPerTree, units)})`,
      status: ls.passPeripheralTrees ? "PASS" : "FAIL",
      ids: plantIds,
    },
    {
      requirement: "Interior Island Trees",
      provided: `${ls.providedInteriorTrees} trees`,
      required: "Per island layout",
      status: ls.providedInteriorTrees > 0 ? "PASS" : "CHECK",
      ids: plantIds,
    },
    {
      requirement: "Total Landscape Bed Area (Interior + Buffer)",
      provided: area(ls.totalLandscapeBedSqFt),
      required: `${area(ls.bufferBedAreaSqFt)} street/perim.`,
      status: "INFO",
      ids: plantIds,
    },
    {
      requirement: "Total Plantings (Trees / Shrubs)",
      provided: `${ls.totalTrees} trees · ${ls.totalShrubs} shrubs`,
      required: `${ls.plantSchedule.length} species groups`,
      status: ls.pass ? "PASS" : "CHECK",
      ids: plantIds,
    },
  ];
  return listForm(
    model,
    def,
    entries.map((row) => ({
      ids: [...row.ids],
      value: (path: string) =>
        path === "requirement"
          ? row.requirement
          : path === "provided"
            ? row.provided
            : path === "required"
              ? row.required
              : path === "status"
                ? row.status
                : "",
    })),
  );
}

export const CIVIL_FORM_SCHEDULES: readonly FormScheduleDef[] = [
  {
    kind: "civil_site_statistics",
    evaluate: evaluateCivilSiteStatisticsForm,
    label: "Site statistics & zoning compliance summary",
    template: CIVIL_SITE_STATISTICS_TEMPLATE,
    source: CIVIL_SITE_SOURCE,
    order: 60,
  },
  {
    kind: "civil_esc_takeoff",
    evaluate: evaluateCivilEscTakeoffForm,
    label: "Phased E&SC quantity takeoff",
    template: CIVIL_ESC_TAKEOFF_TEMPLATE,
    source: CIVIL_SITE_SOURCE,
    order: 61,
  },
  {
    kind: "civil_landscape_compliance",
    evaluate: evaluateCivilLandscapeComplianceForm,
    label: "Landscape & buffer compliance summary",
    template: CIVIL_LANDSCAPE_COMPLIANCE_TEMPLATE,
    source: CIVIL_SITE_SOURCE,
    order: 62,
  },
  { ...SITE_SAFETY_ZONES_FORM, order: 63 },
  { ...SITE_SAFETY_ZONE_SERIES_FORM, order: 64 },
];
