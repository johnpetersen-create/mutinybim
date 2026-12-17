/**
 * Synthetic site checks: native LandXML TIN, parcel and phase limits, authored
 * access and drainage lines, and a sampled native utility run. The report
 * separates an unmet numeric criterion from an unavailable requirement.
 *
 * Run: npm run example -- civil-site-constraints
 */
import { defineScript, civil, building, routes, units, type CivilSiteEvidencePin } from "@permitzip/bim-script";

const ft = units.ft;
const xy = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const FLAT_TIN = '<?xml version="1.0"?><LandXML version="1.2"><Units><Imperial linearUnit="foot"/></Units><Surfaces><Surface name="Review ground"><Definition surfType="TIN"><Pnts><P id="1">0 0 100</P><P id="2">0 40 100</P><P id="3">40 40 100</P><P id="4">40 0 100</P></Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface></Surfaces></LandXML>';

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.label("Review pinned synthetic site constraints");
    ctx.note({ publicNote: "Set a synthetic site datum and build sample terrain, grading limits and utilities to check site constraints." });
    const level = building.level(ctx, { name: "Synthetic utility datum", elevation: ft(90) });
    building.setSiteCrs(ctx, { crsCode: "LOCAL:SYNTHETIC", verticalDatum: "Synthetic datum", linearUnit: "ft" });
    civil.importLandXml(ctx, { landXml: FLAT_TIN, level, roles: { "Review ground": "proposed" } });
    const stage = "review-phase-1";
    ctx.edit({ type: "add_construction_stage", stageId: stage, name: "Synthetic Phase 1", order: 1 });
    const parcel = civil.siteZone(ctx, { name: "Review parcel", purpose: "civil.parcel", level,
      outline: [xy(0, 0), xy(40, 0), xy(40, 40), xy(0, 40)] });
    const limit = civil.siteZone(ctx, { name: "Phase grading limit", purpose: "civil.esc_lod", level, stageId: stage,
      outline: [xy(2, 2), xy(38, 2), xy(38, 38), xy(2, 38)] });
    const footprint = civil.siteZone(ctx, { name: "Authored work footprint", purpose: "civil.esc_stockpile", level, stageId: stage,
      outline: [xy(8, 8), xy(14, 8), xy(14, 14), xy(8, 14)] });
    const access = civil.featureLine(ctx, { name: "Review access", role: "ada_route", level, crossSlopePct: 1,
      vertices: [{ ...xy(8, 8), elevation: ft(100) }, { ...xy(8, 18), gradePctFromPrev: 2 }] });
    const swale = civil.featureLine(ctx, { name: "Review drainage", role: "swale", level,
      vertices: [{ ...xy(20, 20), elevation: ft(100) }, { ...xy(30, 20), gradePctFromPrev: -1 }] });
    const system = { id: "review-storm", kind: "civil.storm", name: "Review storm" } as const;
    const run = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(units.in(4), "pvc"), system,
      height: ft(5), slope: { rise: units.in(0.25), per: ft(1) }, flow: "with_points", points: [xy(5, 25), xy(25, 25)] });
    const ids = ["site", "gs-review-ground", level, stage, parcel, limit, footprint, access, swale, system.id, run.segment(1)];
    const pins = civil.siteEvidencePins(ctx, ids);
    const pin = (id: string): CivilSiteEvidencePin => {
      const match = pins.find((candidate) => candidate?.id === id);
      if (!match) throw new Error("Missing synthetic site evidence for " + id);
      return match;
    };

    const basis = "Synthetic criteria rev 1, for this example only";
    const receipt = civil.siteConstraints(ctx, { site: pin("site"), datum: "Synthetic datum", rules: [
      { id: "elevation", basis, kind: "elevation", surface: pin("gs-review-ground"), at: xy(12, 12), minimum: ft(99.9), maximum: ft(100.1) },
      { id: "parcel", basis, kind: "parcel_footprint", parcel: pin(parcel), footprint: pin(footprint) },
      { id: "phase", basis, kind: "phase_footprint", parcel: pin(parcel), footprint: pin(footprint), limit: pin(limit), stage: pin(stage) },
      { id: "access", basis, kind: "access_grade", line: pin(access), maxGradePct: 3, maxCrossSlopePct: 2 },
      { id: "drainage", basis, kind: "drainage_grade", line: pin(swale), minFallPct: 2 },
      { id: "cover", basis, kind: "sampled_utility_cover", surface: pin("gs-review-ground"), segment: pin(run.segment(1)),
        level: pin(level), system: pin(system.id), minimum: ft(3), step: ft(2) },
      { id: "utility-owner", basis, kind: "external_evidence", role: "utility_owner_approval", reference: "Written utility decision pending" },
    ] });
    if (receipt.counts.meets !== 5 || receipt.counts.doesNotMeet !== 1 || receipt.counts.unresolved !== 1) {
      throw new Error("The synthetic site checks no longer match their expressly authored criteria: " + JSON.stringify(receipt.rows));
    }
    ctx.report("Pinned synthetic site review", receipt);
  },
});
