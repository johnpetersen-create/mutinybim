/**
 * `kitDeclarations()` is the TypeScript the kit hands to agents and editors
 * (the docs site ships it as `script-kit.d.ts`). These tests hold it to three
 * things (issue #289):
 *
 * - It compiles on its own with `skipLibCheck: false`: no undeclared names, no
 *   misplaced modifiers. A new kit signature that names a type the prelude
 *   never declares fails here, so this guards future additions too.
 * - The types it declares for the helpers' options and results have the
 *   runtime's fields with the runtime's optionality.
 * - An array of a union of shapes reads as an array of any of them, not as
 *   "one shape, or an array of the last shape".
 */
import { join } from "node:path";
import { kitDeclarations } from "@permitzip/bim-script";
import { typeCheck, type Finding } from "./support/type-check";

const slash = (p: string) => p.replace(/\\/g, "/");

const KIT = "/kit/bim-script.d.ts";

describe("kitDeclarations() compiles on its own (#289)", () => {
  let findings: Finding[] = [];
  beforeAll(() => {
    findings = typeCheck(new Map([[KIT, kitDeclarations()]]), { skipLibCheck: false });
  }, 120_000);

  it("declares every type name a kit signature uses", () => {
    const undeclared = [...new Set(findings.filter((f) => f.code === 2304).map((f) => /Cannot find name '([^']+)'/.exec(f.text)?.[1] ?? f.text))].sort();
    expect(undeclared).toEqual([]);
  });

  it("has no errors of its own with skipLibCheck off", () => {
    expect(findings).toEqual([]);
  });
});

/** A correct script that uses the helpers whose types were missing. It must type-check. */
const USES_OK = `import { building, cost, defineScript, documents, electrical, markups, plumbing, routes, units,
  type FundingMap, type PinnedCostReport, type PinnedProcurementPlan } from "@permitzip/bim-script";
declare const fundingMap: FundingMap, estimate: PinnedCostReport, budget: PinnedCostReport, procurement: PinnedProcurementPlan;
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "view", "view_template", "sheet", "viewport", "drawing_item", "run_segment", "mep_system"] },
  parameters: {},
  run(ctx) {
    const evidenceIds = ["w-l1-core", "grid-a"] as const;
    ctx.export({ target: "ifc", scope: { kind: "model" }, label: "Record evidence", recordEvidenceIds: evidenceIds });
    // @ts-expect-error The writer takes exact record IDs, not numeric positions.
    ctx.export({ target: "ifc", scope: { kind: "model" }, label: "Invalid evidence", recordEvidenceIds: [1] });
    const map: FundingMap = { ...fundingMap, classificationSystem: "firm:uniformat_ii" };
    const funding = cost.reviewFunding(ctx, estimate, { map, digest: cost.fundingMapDigest(map) }, budget);
    const fundingRows = funding.rows.map(row => ({
      line: row.line, eligibility: row.declared?.eligibility, boundary: row.boundary?.status,
      contributors: row.quantity?.contributors.map(item => item.id), item: row.mode === "procurement" ? row.itemKey : null,
    }));
    const ledger = cost.reviewProcurement(budget, estimate, procurement);
    const amounts = ledger.rows.map(row => row.estimate.amount.minor - row.budget.amount.minor);
    const scopes = cost.reviewProcurementScopeSet([ledger]);
    ctx.report("Cost review", { fundingRows, system: funding.classificationSystem, source: funding.estimate.digest,
      amounts, events: ledger.identity.map(item => item.eventId), exclusion: scopes.partitions[0]?.items[0]?.exclusion.reason });
    const legal = routes.legalAngles({ domain: "pipe", systemKind: "domestic_cold_water", size: routes.pipe(units.in(2), "copper") });
    const headings: readonly number[] = legal.headingsDeg;
    const templates = documents.viewTemplates(ctx).map((t) => t.name + " " + t.locks.join(",") + " " + t.boundViewIds.length);
    const settings = documents.viewSettings(ctx, "v1");
    const cut: number | null = settings.viewRange.cutHeightMm;
    const sets = documents.listStandardNoteSets("plumbing").map((s) => s.id + " " + s.noteCount + " " + s.discipline);
    const sh = documents.sheet(ctx, { number: "P-1", name: "P" });
    documents.placeStandardNotes(ctx, sh, "plumbing-general", { x: units.mm(650), y: units.mm(500) }, { title: "NOTES", excludeNumbers: [2] });
    const legend = documents.placeLegend(ctx, sh, { x: units.mm(10), y: units.mm(10) }, { discipline: "plumbing", includeRiseDrop: ["elbow_up"], columns: 2 });
    documents.updateLegend(ctx, legend, { showQuantities: true });
    const details = documents.linkedDetails(ctx, "p1").map((d) => d.refCode + " " + d.linkKind + " " + (d.sheetNumber ?? ""));
    const linked = documents.detailLinkedElements(ctx, "v1").map((e) => e.elementId + " " + e.label);
    const layout = documents.inspectSheetLayout(ctx, sh);
    const overlaps: number = layout.overlaps.length + layout.items.length + layout.paper.widthMm;
    const disc = electrical.insertDisconnect(ctx, "rtu-1", { fused: true, ratingA: 30, offset: { x: units.mm(-900) } });
    const up: string | null = disc.upstreamLinkId;
    const c = markups.callout(ctx, sh, { at: { x: 10, y: 10 }, text: "Check", status: "open" });
    markups.arrow(ctx, sh, { from: { x: 0, y: 0 }, to: { x: 5, y: 5 }, headLengthMm: 4 });
    markups.cloud(ctx, sh, { min: { x: 0, y: 0 }, max: { x: 5, y: 5 }, scallopMm: 6 });
    markups.highlight(ctx, sh, { from: { x: 0, y: 0 }, to: { x: 5, y: 0 }, opacity: 0.4 });
    markups.comment(ctx, sh, { at: { x: 1, y: 1 }, text: "Why?" });
    markups.attachRevision(ctx, c, { summary: "Move the trap", targetElementIds: ["p1"], revisionStatus: "proposed" });
    markups.setRevisionStatus(ctx, c, "accepted");
    const report = plumbing.outfallReport(ctx, { outfall: "MH-1" });
    const branches: number = report.totalBranches + report.outfalls.reduce((n, o) => n + o.branches.length, 0);
    const groups = building.groupAssignmentReview(ctx, { ids: ["a", "b"], group: "grp-general" });
    if (groups.ok && groups.command) ctx.edit(groups.command);
    const gap = building.wallGapRepairPreview(ctx, { level: "L1", inside: { x: units.ft(9), y: units.ft(6) } });
    if (gap.ok) ctx.edit(gap.command);
    ctx.edit({ type: "edit_schedule", viewId: "v", steps: [{ op: "totals", show: true }, { op: "resize_column", columnId: "c", widthMm: 20 }] });
    ctx.report("all", { headings, templates, cut, sets, details, linked, overlaps, up, branches });
  },
});
`;

/** Calls those helpers with options and fields they never take or return. Each line must fail the type check. */
const USES_WRONG = `import { defineScript, documents, markups, plumbing, units } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const sh = documents.sheet(ctx, { number: "P-1", name: "P" });
    markups.callout(ctx, sh, { at: { x: 1, y: 1 }, text: "x", notAnOption: 1 });
    documents.placeStandardNotes(ctx, sh, "electrical-general", { x: units.mm(650), y: units.mm(500) }, { notAnOption: true });
    const n: number = plumbing.outfallReport(ctx).notAField;
    ctx.edit({ type: "edit_schedule", viewId: "v", steps: { op: "totals", show: true } });
    ctx.report("n", n);
  },
});
`;

/** Each declared type against the runtime type it stands for (kernel G, library L, kit R). */
const CHECKS: readonly (readonly [string, string])[] = [
  // The package can return narrower values (fixed octave centres, source and ventilation literals).
  // Every exported result must still fit the declaration a script author sees.
  ["ScanDeviationSpec", "Same<K.ScanDeviationSpec, R.ScanDeviationSpec>"],
  ["ScanDeviationReport", "Same<K.ScanDeviationReport, R.ScanDeviationReport>"],
  ["WallDeviation", "Same<K.WallDeviation, R.ScanDeviationReport['walls'][number]>"],
  ["CompareScanProgressSpec", "Same<K.CompareScanProgressSpec, R.CompareScanProgressSpec>"],
  ["CompareScanProgressReport", "Same<K.CompareScanProgressReport, R.CompareScanProgressReport>"],
  ["CompareScannedServicesSpec", "Same<K.CompareScannedServicesSpec, R.CompareScannedServicesSpec>"],
  ["CompareScannedServicesResult", "Same<K.CompareScannedServicesResult, R.CompareScannedServicesResult>"],
  ["ScannedServiceResult", "Same<K.ScannedServiceResult, R.ScannedServiceResult>"],
  ["UnmodeledScanClusterResult", "Same<K.UnmodeledScanClusterResult, R.UnmodeledScanClusterResult>"],
  ["LatestUnderlayOptions", "Same<K.LatestUnderlayOptions, R.LatestUnderlayOptions>"],
  ["UnderlayRevisionEntry", "Same<K.UnderlayRevisionEntry, R.UnderlayRevisionEntry>"],
  ["LatestUnderlayResult", "Same<K.LatestUnderlayResult, R.LatestUnderlayResult>"],
  ["UnderlaySummary", "Same<K.UnderlaySummary, R.UnderlaySummary>"],
  ["ReflectionPointMm", "Same<K.ReflectionPointMm, R.ReflectionPointMm>"],
  ["ReflectionResult", "R.ReflectionResult extends K.ReflectionResult ? true : false"],
  ["RoomResponse", "R.RoomResponse extends K.RoomResponse ? true : false"],
  ["ListeningComparison", "SameUnion<K.ListeningComparison, R.ListeningComparison>"],
  ["ReadingReview", "R.ReadingReview extends K.ReadingReview ? true : false"],
  ["DecayDifference", "R.DecayDifference extends K.DecayDifference ? true : false"],
  ["OctaveDecay", "Same<K.OctaveDecay, R.OctaveDecay>"],
  ["EarlyTrace", "SameUnion<K.EarlyTrace, R.EarlyTrace>"],
  ["StructuralLoadCriteriaReadResult", "Same<K.StructuralLoadCriteriaReadResult, R.StructuralLoadCriteriaReadResult>"],
  ["StructuralLoadCriterionKey", "SameUnion<K.StructuralLoadCriterionKey, R.StructuralLoadCriterionKey>"],
  ["EquipmentWeightInput", "Same<Parameters<typeof K.structural.equipmentWeight>[0], R.EquipmentWeightInput>"],
  ["EquipmentWeightResult", "Same<ReturnType<typeof K.structural.equipmentWeight>, R.EquipmentWeightResult>"],
  ["StructuralSimpleBeamInput", "Same<Parameters<typeof K.structural.simpleBeamFromCriteria>[1], R.StructuralSimpleBeamFromCriteriaInput>"],
  // The nested calculation uses the same public RunResult as ctx.calc.
  ["StructuralSimpleBeamResult", 'Same<Omit<K.StructuralSimpleBeamFromCriteriaResult, "calculation">, Omit<R.StructuralSimpleBeamFromCriteriaResult, "calculation">>'],
  ["SimpleBeamReactionBoundsInput", "Same<Parameters<typeof K.structural.simpleBeamReactionBounds>[0], R.SimpleBeamReactionBoundsInput>"],
  ["SimpleBeamReactionBoundsResult", "Same<ReturnType<typeof K.structural.simpleBeamReactionBounds>, R.SimpleBeamReactionBoundsResult>"],
  ["SeismicDriftCheckSpec", "Same<Parameters<typeof K.structural.seismicDriftCheck>[1], R.SeismicDriftCheckSpec>"],
  ["SeismicDriftCheckResult", 'Same<Omit<K.SeismicDriftCheckResult, "calculation">, Omit<R.SeismicDriftCheckResult, "calculation">>'],
  ["SeismicDriftBlockSpec", "Same<Parameters<typeof K.structural.seismicDriftBlock>[0], R.SeismicDriftBlockSpec>"],
  ["PowerFactorCapacitorSpec", "Same<Parameters<typeof K.electrical.powerFactorCapacitor>[1], R.PowerFactorCapacitorSpec>"],
  ["PowerFactorCapacitorDetail", "Same<K.PowerFactorCapacitorDetail, R.PowerFactorCapacitorDetail>"],
  ["PowerFactorCapacitorResult", 'Same<Omit<K.PowerFactorCapacitorResult, "calculation">, Omit<R.PowerFactorCapacitorResult, "calculation">>'],
  ["PowerFactorCapacitorBlock", "Same<ReturnType<typeof K.electrical.powerFactorCapacitorBlock>, R.PowerFactorCapacitorBlock>"],
  ["SeismicDriftBlockOptions", "Same<ReturnType<typeof K.structural.seismicDriftBlock>, R.SeismicDriftBlockOptions>"],
  ["NdsTimberColumnCheckSpec", "Same<Parameters<typeof K.structural.ndsTimberColumnCheck>[1], R.NdsTimberColumnCheckSpec>"],
  ["NdsTimberColumnCheckResult", 'Same<Omit<K.NdsTimberColumnCheckResult, "calculation">, Omit<R.NdsTimberColumnCheckResult, "calculation">>'],
  ["NdsTimberColumnBlockSpec", "Same<Parameters<typeof K.structural.ndsTimberColumnBlock>[0], R.NdsTimberColumnBlockSpec>"],
  ["NdsTimberColumnBlockResult", "Same<ReturnType<typeof K.structural.ndsTimberColumnBlock>, R.NdsTimberColumnBlockResult>"],
  ["CivilBioretentionBasinSpec", "Same<Parameters<typeof K.civil.bioretentionBasin>[1], R.CivilBioretentionBasinSpec>"],
  ["CivilBioretentionBasinCheckResult", 'Same<Omit<K.CivilBioretentionBasinCheckResult, "calculation">, Omit<R.CivilBioretentionBasinCheckResult, "calculation">>'],
  ["CivilBioretentionBasinBlockSpec", "Same<Parameters<typeof K.civil.bioretentionBasinBlock>[0], R.CivilBioretentionBasinBlockSpec>"],
  ["CivilBioretentionBasinBlockResult", "Same<ReturnType<typeof K.civil.bioretentionBasinBlock>, R.CivilBioretentionBasinBlockResult>"],
  ["RcBeamTorsionSpec", "Same<Parameters<typeof K.structural.rcBeamTorsion>[1], R.RcBeamTorsionSpec>"],
  ["RcBeamTorsionCheckResult", 'Same<Omit<K.RcBeamTorsionCheckResult, "calculation">, Omit<R.RcBeamTorsionCheckResult, "calculation">>'],
  ["RcBeamTorsionBlockSpec", "Same<Parameters<typeof K.structural.rcBeamTorsionBlock>[0], R.RcBeamTorsionBlockSpec>"],
  ["RcBeamTorsionBlockResult", "Same<ReturnType<typeof K.structural.rcBeamTorsionBlock>, R.RcBeamTorsionBlockResult>"],
  ["CivilSoilConsolidationSpec", "Same<Parameters<typeof K.civil.soilConsolidation>[1], R.CivilSoilConsolidationSpec>"],
  ["CivilSoilConsolidationResult", "Same<ReturnType<typeof K.civil.soilConsolidation>, R.CivilSoilConsolidationResult>"],
  ["CivilSoilConsolidationBlockSpec", "Same<Parameters<typeof K.civil.soilConsolidationBlock>[1], R.CivilSoilConsolidationBlockSpec>"],
  ["CivilSoilConsolidationBlockResult", "Same<ReturnType<typeof K.civil.soilConsolidationBlock>, R.CivilSoilConsolidationBlockResult>"],
  ["DataCenterCoolingSpec", "Same<Parameters<typeof K.mechanical.dataCenterCooling>[1], R.DataCenterCoolingSpec>"],
  ["DataCenterCoolingBlockSpec", "Same<Parameters<typeof K.mechanical.dataCenterCoolingBlock>[0], R.DataCenterCoolingBlockSpec>"],
  ["DataCenterCoolingBlock", "Same<ReturnType<typeof K.mechanical.dataCenterCoolingBlock>, R.DataCenterCoolingBlock>"],
  ["ArcFlashIeee1584Spec", "Same<Parameters<typeof K.electrical.arcFlashIeee1584>[1], R.ArcFlashIeee1584Spec>"],
  ["ArcFlashIeee1584Result", 'Same<Omit<K.ArcFlashIeee1584Result, "calculation">, Omit<R.ArcFlashIeee1584Result, "calculation">>'],
  ["ArcFlashIeee1584BlockSpec", "Same<Parameters<typeof K.electrical.arcFlashIeee1584Block>[0], R.ArcFlashIeee1584BlockSpec>"],
  ["ArcFlashIeee1584BlockOptions", "Same<ReturnType<typeof K.electrical.arcFlashIeee1584Block>, R.ArcFlashIeee1584BlockOptions>"],
  ["EvseEmsNec625Spec", "Same<Parameters<typeof K.electrical.evseEmsNec625>[1], R.EvseEmsNec625Spec>"],
  ["EvseEmsNec625CheckResult", 'Same<Omit<K.EvseEmsNec625CheckResult, "calculation">, Omit<R.EvseEmsNec625CheckResult, "calculation">>'],
  ["EvseEmsNec625BlockSpec", "Same<Parameters<typeof K.electrical.evseEmsNec625Block>[0], R.EvseEmsNec625BlockSpec>"],
  ["EvseEmsNec625BlockResult", "Same<ReturnType<typeof K.electrical.evseEmsNec625Block>, R.EvseEmsNec625BlockResult>"],
  ["NacVoltageDropSpec", "Same<Parameters<typeof K.electrical.nacVoltageDrop>[1], R.NacVoltageDropSpec>"],
  ["NacVoltageDropResult", "Same<ReturnType<typeof K.electrical.nacVoltageDrop>, R.NacVoltageDropResult>"],
  ["NacVoltageDropBlockSpec", "Same<Parameters<typeof K.electrical.nacVoltageDropBlock>[1], R.NacVoltageDropBlockSpec>"],
  ["NacVoltageDropBlockResult", "Same<ReturnType<typeof K.electrical.nacVoltageDropBlock>, R.NacVoltageDropBlockResult>"],
  ["CoolingTowerSizingSpec", "Same<Parameters<typeof K.mechanical.coolingTowerSizing>[1], R.CoolingTowerSizingSpec>"],
  ["CoolingTowerSizingResult", 'Same<Omit<K.CoolingTowerSizingResult, "calculation">, Omit<R.CoolingTowerSizingResult, "calculation">>'],
  ["CoolingTowerBlockSpec", "Same<Parameters<typeof K.mechanical.coolingTowerBlock>[0], R.CoolingTowerBlockSpec>"],
  ["CoolingTowerBlockOptions", "Same<ReturnType<typeof K.mechanical.coolingTowerBlock>, R.CoolingTowerBlockOptions>"],
  ["Ashrae901FanPowerSpec", "Same<Parameters<typeof K.mechanical.ashrae901FanPower>[1], R.Ashrae901FanPowerSpec>"],
  ["Ashrae901FanPowerResult", 'Same<Omit<K.Ashrae901FanPowerResult, "calculation">, Omit<R.Ashrae901FanPowerResult, "calculation">>'],
  ["Ashrae901FanPowerBlockSpec", "Same<Parameters<typeof K.mechanical.ashrae901FanPowerBlock>[0], R.Ashrae901FanPowerBlockSpec>"],
  ["Ashrae901FanPowerBlockOptions", "Same<ReturnType<typeof K.mechanical.ashrae901FanPowerBlock>, R.Ashrae901FanPowerBlockOptions>"],
  ["SteamPipeSizingSpec", "Same<Parameters<typeof K.mechanical.steamPipeSizing>[1], R.SteamPipeSizingSpec>"],
  ["SteamPipeSizingResult", 'Same<Omit<K.SteamPipeSizingResult, "calculation">, Omit<R.SteamPipeSizingResult, "calculation">>'],
  ["SteamPipeSizingBlockSpec", "Same<Parameters<typeof K.mechanical.steamPipeSizingBlock>[0], R.SteamPipeSizingBlockSpec>"],
  ["SteamPipeSizingBlockOptions", "Same<ReturnType<typeof K.mechanical.steamPipeSizingBlock>, R.SteamPipeSizingBlockOptions>"],
  ["ChillerPlantSizingSpec", "Same<Parameters<typeof K.mechanical.chillerPlantSizing>[1], R.ChillerPlantSizingSpec>"],
  ["ChillerPlantSizingResult", 'Same<Omit<K.ChillerPlantSizingResult, "calculation">, Omit<R.ChillerPlantSizingResult, "calculation">>'],
  ["ChillerPlantBlockSpec", "Same<Parameters<typeof K.mechanical.chillerPlantBlock>[0], R.ChillerPlantBlockSpec>"],
  ["ChillerPlantBlockOptions", "Same<ReturnType<typeof K.mechanical.chillerPlantBlock>, R.ChillerPlantBlockOptions>"],
  ["BoilerSizingSpec", "Same<Parameters<typeof K.mechanical.boilerSizing>[1], R.BoilerSizingSpec>"],
  ["BoilerSizingDetail", "Same<K.BoilerSizingDetail, R.BoilerSizingDetail>"],
  ["BoilerSizingCheckResult", 'Same<Omit<K.BoilerSizingCheckResult, "calculation">, Omit<R.BoilerSizingCheckResult, "calculation">>'],
  ["BoilerSizingBlockSpec", "Same<Parameters<typeof K.mechanical.boilerSizingBlock>[0], R.BoilerSizingBlockSpec>"],
  ["BoilerSizingBlockOptions", "Same<ReturnType<typeof K.mechanical.boilerSizingBlock>, R.BoilerSizingBlockOptions>"],
  ["ChilledBeamSizingSpec", "Same<Parameters<typeof K.mechanical.chilledBeamSizing>[1], R.ChilledBeamSizingSpec>"],
  ["ChilledBeamSizingResult", 'Same<Omit<K.ChilledBeamSizingResult, "calculation">, Omit<R.ChilledBeamSizingResult, "calculation">>'],
  ["ChilledBeamBlockResult", "Same<ReturnType<typeof K.mechanical.chilledBeamBlock>, R.ChilledBeamBlockResult>"],
  ["LabHoodType", "SameUnion<K.LabHoodType, R.LabHoodType>"],
  ["LabRoomPressureMode", "SameUnion<K.LabRoomPressureMode, R.LabRoomPressureMode>"],
  ["LabHoodGroupSpec", "Same<K.LabHoodGroupSpec, R.LabHoodGroupSpec>"],
  ["LabFumeHoodExhaustSpec", "Same<Parameters<typeof K.mechanical.labFumeHoodExhaust>[1], R.LabFumeHoodExhaustSpec>"],
  ["LabFumeHoodExhaustBlockSpec", "Same<Parameters<typeof K.mechanical.labFumeHoodExhaustBlock>[0], R.LabFumeHoodExhaustBlockSpec>"],
  ["LabFumeHoodExhaustBlock", "Same<ReturnType<typeof K.mechanical.labFumeHoodExhaustBlock>, R.LabFumeHoodExhaustBlock>"],
  ["ExpansionTankSizingSpec", "Same<Parameters<typeof K.plumbing.expansionTankSizing>[1], R.ExpansionTankSizingSpec>"],
  ["ExpansionTankSizingResult", 'Same<Omit<K.ExpansionTankSizingResult, "calculation">, Omit<R.ExpansionTankSizingResult, "calculation">>'],
  ["ExpansionTankSizingBlockSpec", "Same<Parameters<typeof K.plumbing.expansionTankSizingBlock>[0], R.ExpansionTankSizingBlockSpec>"],
  ["ExpansionTankSizingBlockOptions", "Same<ReturnType<typeof K.plumbing.expansionTankSizingBlock>, R.ExpansionTankSizingBlockOptions>"],
  ["RainwaterHarvestingSpec", "Same<Parameters<typeof K.plumbing.rainwaterHarvesting>[1], R.RainwaterHarvestingSpec>"],
  ["RainwaterHarvestingResult", 'Same<Omit<K.RainwaterHarvestingResult, "calculation">, Omit<R.RainwaterHarvestingResult, "calculation">>'],
  ["RainwaterHarvestingBlockSpec", "Same<Parameters<typeof K.plumbing.rainwaterHarvestingBlock>[0], R.RainwaterHarvestingBlockSpec>"],
  ["RainwaterHarvestingBlockOptions", "Same<ReturnType<typeof K.plumbing.rainwaterHarvestingBlock>, R.RainwaterHarvestingBlockOptions>"],
  ["RainwaterMonthlyBalanceRow", "Same<K.RainwaterMonthlyBalanceRow, R.RainwaterMonthlyBalanceRow>"],
  ["RainwaterComplianceNote", "Same<K.RainwaterComplianceNote, R.RainwaterComplianceNote>"],
  ["RainwaterHarvestingDetail", "Same<K.RainwaterHarvestingDetail, R.RainwaterHarvestingDetail>"],
  ["OilInterceptorSpec", "Same<Parameters<typeof K.plumbing.oilInterceptor>[1], R.OilInterceptorSpec>"],
  ["OilInterceptorResult", "Same<ReturnType<typeof K.plumbing.oilInterceptor>, R.OilInterceptorResult>"],
  ["OilInterceptorBlockSpec", "Same<Parameters<typeof K.plumbing.oilInterceptorBlock>[1], R.OilInterceptorBlockSpec>"],
  ["OilInterceptorBlockResult", "Same<ReturnType<typeof K.plumbing.oilInterceptorBlock>, R.OilInterceptorBlockResult>"],
  ["CompressedAirReceiverSpec", "Same<Parameters<typeof K.plumbing.compressedAirReceiver>[1], R.CompressedAirReceiverSpec>"],
  ["CompressedAirReceiverResult", "Same<ReturnType<typeof K.plumbing.compressedAirReceiver>, R.CompressedAirReceiverResult>"],
  ["CompressedAirReceiverBlockSpec", "Same<Parameters<typeof K.plumbing.compressedAirReceiverBlock>[1], R.CompressedAirReceiverBlockSpec>"],
  ["CompressedAirReceiverBlockResult", "Same<ReturnType<typeof K.plumbing.compressedAirReceiverBlock>, R.CompressedAirReceiverBlockResult>"],
  // What a script draws and moves a character with.
  ["PartAvatarSpec", "Same<K.PartAvatarSpec, NonNullable<Parameters<R.PartBuilder[\"avatar\"]>[0]>>"],
  ["PartSkinSpec", "Same<K.PartSkinSpec, Parameters<R.PartBuilder[\"skin\"]>[0]>"],
  ["skin", "Same<Parameters<K.PartBuilder[\"skin\"]>[0], Parameters<R.PartBuilder[\"skin\"]>[0]>"],
  ["PartSkinPatch", "Same<K.PartSkinPatch, Parameters<R.PartBuilder[\"skin\"]>[0][\"patches\"][number]>"],
  ["skinRing", "Same<Parameters<typeof K.parts.skinRing>[1], Parameters<typeof R.parts.skinRing>[1]>"],
  ["mirrorSkin", "Same<Parameters<typeof K.parts.mirrorSkin>[1], Parameters<typeof R.parts.mirrorSkin>[1]>"],
  ["ComponentRatingReview", "Same<K.ComponentRatingReview, ReturnType<typeof R.documents.reviewComponentRatings>>"],
  ["WallGapEnd", "Same<K.WallGapEnd, G.WallGapEnd>"],
  ["AreaAllowance", "Same<K.AreaAllowance, R.AreaAllowance>"],
  ["TakeoffOptions", "SameUnion<[K.TakeoffOptions, Required<K.TakeoffOptions>], [NonNullable<Parameters<typeof R.cost.takeoff>[1]>, Required<NonNullable<Parameters<typeof R.cost.takeoff>[1]>>]>"],
  ["TakeoffTotal", "Same<K.TakeoffTotal, ReturnType<typeof R.cost.takeoff>[number]>"],
  ["SlopeRatioFormatOptions", "Same<K.SlopeRatioFormatOptions, U.SlopeRatioFormatOptions>"],
  ["BearingDmsFormatOptions", "Same<K.BearingDmsFormatOptions, U.BearingDmsFormatOptions>"],
  // Same misses an optional field left out of a nested object, so these compare the object itself.
  ["TakeoffTotalGroup", 'Same<K.TakeoffTotal["group"], ReturnType<typeof R.cost.takeoff>[number]["group"]>'],
  ["TakeoffTotalMeasure", 'Same<K.TakeoffTotal["measure"], ReturnType<typeof R.cost.takeoff>[number]["measure"]>'],
  ["SiteDesignConditionSpec", "Same<K.SiteDesignConditionSpec, R.SiteDesignConditionSpec>"],
  ["SiteDesignCondition", 'Same<K.SiteLocationReport["designConditions"][number], R.SiteLocationReport["designConditions"][number]>'],
  ["SurfaceElevationSpec", "Same<K.SurfaceElevationSpec, R.SurfaceElevationSpec>"],
  // Only a sampled path has a station.
  ["SurfaceSample", 'Same<K.SurfaceSample, Omit<NonNullable<ReturnType<typeof R.building.surfaceElevation>>, "stationMm">>'],
  ["CivilImportLandXmlPipeNetworksSpec", "Same<K.CivilImportLandXmlPipeNetworksSpec, R.CivilImportLandXmlPipeNetworksSpec>"],
  ["CivilSheetPileWallSpec", "Same<K.CivilSheetPileWallSpec, R.CivilSheetPileWallSpec>"],
  ["CivilSheetPileWallBlockSpec", "Same<K.CivilSheetPileWallBlockSpec, R.CivilSheetPileWallBlockSpec>"],
  ["CivilSheetPileWallBlock", "Same<K.CivilSheetPileWallBlock, R.CivilSheetPileWallBlock>"],
  ["PlateHeatExchangerApplication", "SameUnion<K.PlateHeatExchangerApplication, R.PlateHeatExchangerApplication>"],
  ["PlateHeatExchangerFluid", "SameUnion<K.PlateHeatExchangerFluid, R.PlateHeatExchangerFluid>"],
  ["PlateHeatExchangerSpec", "Same<K.PlateHeatExchangerSpec, R.PlateHeatExchangerSpec>"],
  ["PlateHeatExchangerBlockSpec", "Same<K.PlateHeatExchangerBlockSpec, R.PlateHeatExchangerBlockSpec>"],
  ["PlateHeatExchangerBlock", "Same<K.PlateHeatExchangerBlock, R.PlateHeatExchangerBlock>"],
  ["ElectricalSelectiveCoordinationSpec", "Same<K.ElectricalSelectiveCoordinationSpec, R.ElectricalSelectiveCoordinationSpec>"],
  ["ElectricalSelectiveCoordinationBlockSpec", "Same<K.ElectricalSelectiveCoordinationBlockSpec, R.ElectricalSelectiveCoordinationBlockSpec>"],
  ["ElectricalSelectiveCoordinationBlock", "Same<K.ElectricalSelectiveCoordinationBlock, R.ElectricalSelectiveCoordinationBlock>"],
  ["CivilCulvertHydraulicsSpec", "Same<Parameters<typeof K.civil.culvertHydraulics>[1], R.CivilCulvertHydraulicsSpec>"],
  ["CivilCulvertHydraulicsBlockOptions", "Same<NonNullable<Parameters<typeof K.civil.placeCulvertHydraulics>[4]>, R.CivilCulvertHydraulicsBlockOptions>"],
  ["CivilAashtoPavementSpec", "Same<K.CivilAashtoPavementSpec, R.CivilAashtoPavementSpec>"],
  ["CivilPavementLayerSpec", "Same<K.CivilPavementLayerSpec, R.CivilPavementLayerSpec>"],
  ["CivilAashtoPavementDetail", "Same<K.CivilAashtoPavementDetail, R.CivilAashtoPavementDetail>"],
  ["CivilAashtoPavementResult", 'Same<Omit<K.CivilAashtoPavementResult, "calculation">, Omit<R.CivilAashtoPavementResult, "calculation">>'],
  ["CivilAashtoPavementBlockResult", "Same<K.CivilAashtoPavementBlockResult, R.CivilAashtoPavementBlockResult>"],
  ["CivilGravitySewerSpec", "Same<K.CivilGravitySewerSpec, R.CivilGravitySewerSpec>"],
  ["CivilGravitySewerBlockSpec", "Same<K.CivilGravitySewerBlockSpec, R.CivilGravitySewerBlockSpec>"],
  ["CivilGravitySewerBlock", "Same<K.CivilGravitySewerBlock, R.CivilGravitySewerBlock>"],
  ["HandoffAreaBasis", "Same<K.HandoffAreaBasis, G.HandoffAreaBasis>"],
  ["RunAngleConstraintsInput", "Same<K.RunAngleConstraintsInput, G.RunAngleConstraintsInput>"],
  ["DraftingCategory", "SameUnion<K.DraftingCategory, G.DraftingCategory>"],
  ["CivilSanitaryHydraulicsSpec", "Same<K.CivilSanitaryHydraulicsSpec, R.CivilSanitaryHydraulicsSpec>"],
  ["CivilSanitaryLiftStationSpec", "Same<K.CivilSanitaryLiftStationSpec, R.CivilSanitaryLiftStationSpec>"],
  ["CivilSanitaryLiftStationDetail", "Same<K.CivilSanitaryLiftStationDetail, R.CivilSanitaryLiftStationDetail>"],
  ["CivilSanitaryLiftStationResult", 'Same<Omit<K.CivilSanitaryLiftStationResult, "calculation">, Omit<R.CivilSanitaryLiftStationResult, "calculation">>'],
  ["CivilSanitaryLiftStationBlockResult", "Same<K.CivilSanitaryLiftStationBlockResult, R.CivilSanitaryLiftStationBlockResult>"],
  ["CivilSlopeStabilitySpec", "Same<K.CivilSlopeStabilitySpec, R.CivilSlopeStabilitySpec>"],
  ["CivilSlopeStabilitySlipCircleSpec", "Same<K.CivilSlopeStabilitySlipCircleSpec, R.CivilSlopeStabilitySlipCircleSpec>"],
  ["CivilSlopeStabilityDetail", "Same<K.CivilSlopeStabilityDetail, R.CivilSlopeStabilityDetail>"],
  ["CivilSlopeStabilityResult", 'Same<Omit<K.CivilSlopeStabilityResult, "calculation">, Omit<R.CivilSlopeStabilityResult, "calculation">>'],
  ["CivilSlopeStabilityBlockSpec", "Same<K.CivilSlopeStabilityBlockSpec, R.CivilSlopeStabilityBlockSpec>"],
  ["CivilSlopeStabilityBlockResult", "Same<K.CivilSlopeStabilityBlockResult, R.CivilSlopeStabilityBlockResult>"],
  ["PricingBaseline", "Same<K.PricingBaseline, R.PricingBaseline>"],
  ["PricingBaselineCovered", 'Same<K.PricingBaseline["covered"], R.PricingBaseline["covered"]>'],
  ["PricingBaselineElement", 'Same<K.PricingBaseline["elements"][string], R.PricingBaseline["elements"][string]>'],
  ["AuditPricingIntegrityOptions", 'Same<Omit<K.AuditPricingIntegrityOptions, "sources">, Omit<R.AuditPricingIntegrityOptions, "sources">>'],
  ["CostRate", "Same<K.CostRate, G.CostRate>"],
  ["CostReportLine", "Same<K.CostReportLine, G.CostReportLine>"],
  ["CostReportClassificationTable", "Same<K.CostReportClassificationTable, G.CostReportClassificationTable>"],
  ["CostReportClassificationCheckOptions", "Same<K.CostReportClassificationCheckOptions, G.CostReportClassificationCheckOptions>"],
  ["CostReportCheckOptions", "Same<K.CostReportCheckOptions, G.CostReportCheckOptions>"],
  ["CostReportFinding", "SameUnion<K.CostReportFinding, G.CostReportFinding>"],
  ["CostReportClassificationMismatch", "Same<K.CostReportClassificationMismatch, G.CostReportClassificationMismatch>"],
  ["CostReportCheck", "Same<K.CostReportCheck, G.CostReportCheck>"],
  ["CostReconcileReportCheck", "Same<K.CostReconcileReportCheck, G.CostReconcileReportCheck>"],
  ["CostReconcileOptions", "Same<K.CostReconcileOptions, G.CostReconcileOptions>"],
  ["CheckedCostReconciliation", "Same<K.CheckedCostReconciliation, G.CheckedCostReconciliation>"],
  ["PricedDeltaLine", "Same<K.PricedDeltaLine, G.PricedDeltaLine>"],
  ["PricingIntegrityAudit", "Same<K.PricingIntegrityAudit, R.PricingIntegrityAudit>"],
  ["LegalRunAngles", "Same<K.LegalRunAngles, G.LegalRunAngles>"],
  ["ViewTemplateSummary", "Same<K.ViewTemplateSummary, R.ViewTemplateSummary>"],
  ["viewTemplates", "Same<K.ViewTemplateSummary, ReturnType<typeof R.documents.viewTemplates>[number]>"],
  ["ViewSettingsReport", "Same<K.ViewSettingsReport, R.ViewSettingsReport>"],
  ["viewSettings", "Same<K.ViewSettingsReport, ReturnType<typeof R.documents.viewSettings>>"],
  ["StandardNoteSetSummary", "Same<K.StandardNoteSetSummary, R.StandardNoteSetSummary>"],
  ["listStandardNoteSets", "Same<K.StandardNoteSetSummary, ReturnType<typeof L.listStandardNoteSets>[number]>"],
  ["FormatStandardNoteOptions", "Same<K.FormatStandardNoteOptions, L.FormatStandardNoteOptions>"],
  ["PlaceLegendOptions", "Same<K.PlaceLegendOptions, R.PlaceLegendOptions>"],
  ["LinkedDetailRef", "Same<K.LinkedDetailRef, G.LinkedDetailRef>"],
  ["LinkedDetailElementRef", "Same<K.LinkedDetailElementRef, G.LinkedDetailElementRef>"],
  ["SheetLayoutInspection", "Same<K.SheetLayoutInspection, R.SheetLayoutInspection>"],
  ["ScriptExportEvidence", 'Same<Pick<K.ScriptExportRequest, "recordEvidenceIds">, Pick<R.ScriptExportRequest, "recordEvidenceIds">>'],
  ["ScriptExportOptions", 'Same<Pick<K.ScriptExportRequest, "options">, Pick<R.ScriptExportRequest, "options">>'],
  ["CivilExportLandXmlFileSpec", "Same<K.CivilExportLandXmlFileSpec, NonNullable<Parameters<typeof R.civil.exportLandXmlFile>[1]>>"],
  ["RadianceExportFileSpec", "Same<K.RadianceExportFileSpec, NonNullable<Parameters<typeof R.electrical.exportRadianceFile>[1]>>"],
  ["AnnualDaylightStudySpec", "Same<K.AnnualDaylightStudySpec, Parameters<typeof R.electrical.annualDaylightStudy>[1]>"],
  ["AnnualDaylightStudyResult", "Same<K.AnnualDaylightStudyResult, ReturnType<typeof R.electrical.annualDaylightStudy>>"],
  ["GeneratorSizingSpec", "Same<K.GeneratorSizingSpec, Parameters<typeof R.electrical.generatorSizing>[1]>"],
  ["GeneratorSizingCheckResult", 'Same<Omit<K.GeneratorSizingCheckResult, "calculation">, Omit<R.GeneratorSizingCheckResult, "calculation">>'],
  ["GeneratorSizingBlockSpec", "Same<K.GeneratorSizingBlockSpec, Parameters<typeof R.electrical.generatorSizingBlock>[0]>"],
  ["GeneratorSizingBlockOptions", "Same<K.GeneratorSizingBlockOptions, ReturnType<typeof R.electrical.generatorSizingBlock>>"],
  ["SolarPvSizingSpec", "Same<K.SolarPvSizingSpec, Parameters<typeof R.electrical.solarPvSizing>[1]>"],
  ["SolarPvSizingResult", 'Same<Omit<K.SolarPvSizingResult, "calculation">, Omit<ReturnType<typeof R.electrical.solarPvSizing>, "calculation">>'],
  ["SolarPvSizingBlockResult", "Same<K.SolarPvSizingBlockResult, ReturnType<typeof R.electrical.solarPvSizingBlock>>"],
  ["MotorStartingVdSpec", "Same<K.MotorStartingVdSpec, Parameters<typeof R.electrical.motorStartingVd>[1]>"],
  ["MotorStartingVdResult", "Same<K.MotorStartingVdResult, ReturnType<typeof R.electrical.motorStartingVd>>"],
  ["MotorStartingVdBlockSpec", "Same<K.MotorStartingVdBlockSpec, Parameters<typeof R.electrical.motorStartingVdBlock>[1]>"],
  ["MotorStartingVdBlockResult", "Same<K.MotorStartingVdBlockResult, ReturnType<typeof R.electrical.motorStartingVdBlock>>"],
  ["MotorStarterComparisonRow", "Same<K.MotorStarterComparisonRow, R.MotorStarterComparisonRow>"],
  ["MotorStartingImpedanceSummary", "Same<K.MotorStartingImpedanceSummary, R.MotorStartingImpedanceSummary>"],
  ["MotorStarterType", "SameUnion<K.MotorStarterType, R.MotorStarterType>"],
  ["NemaMotorCodeLetter", "SameUnion<K.NemaMotorCodeLetter, R.NemaMotorCodeLetter>"],
  ["AnnualDaylightRoomResult", "Same<K.AnnualDaylightRoomResult, R.AnnualDaylightRoomResult>"],
  ["AnnualDaylightUnstudiedRoom", "Same<K.AnnualDaylightUnstudiedRoom, R.AnnualDaylightUnstudiedRoom>"],
  ["HarmonicDistortionCheckSpec", "Same<Parameters<typeof K.electrical.harmonicDistortionCheck>[1], R.HarmonicDistortionCheckSpec>"],
  ["HarmonicDistortionCheckResult", 'Same<Omit<K.HarmonicDistortionCheckResult, "calculation">, Omit<R.HarmonicDistortionCheckResult, "calculation">>'],
  ["HarmonicDistortionBlockSpec", "Same<Parameters<typeof K.electrical.harmonicDistortionBlock>[0], R.HarmonicDistortionBlockSpec>"],
  ["HarmonicDistortionBlockOptions", "Same<ReturnType<typeof K.electrical.harmonicDistortionBlock>, R.HarmonicDistortionBlockOptions>"],
  ["GroundGridIeee80Spec", "Same<K.GroundGridIeee80Spec, R.GroundGridIeee80Spec>"],
  ["GroundGridIeee80Result", "Same<K.GroundGridIeee80Result, R.GroundGridIeee80Result>"],
  ["GroundGridIeee80CheckResult", 'Same<Omit<K.GroundGridIeee80CheckResult, "calculation">, Omit<R.GroundGridIeee80CheckResult, "calculation">>'],
  ["GroundGridIeee80BlockResult", "Same<K.GroundGridIeee80BlockResult, R.GroundGridIeee80BlockResult>"],
  ["CableTrayNec392Spec", "Same<K.CableTrayNec392Spec, Parameters<typeof R.electrical.cableTrayNec392>[1]>"],
  ["CableTrayNec392Result", "Same<K.CableTrayNec392Result, ReturnType<typeof R.electrical.cableTrayNec392>>"],
  ["CableTrayNec392BlockSpec", "Same<K.CableTrayNec392BlockSpec, Parameters<typeof R.electrical.cableTrayNec392Block>[1]>"],
  ["CableTrayNec392BlockResult", "Same<K.CableTrayNec392BlockResult, ReturnType<typeof R.electrical.cableTrayNec392Block>>"],
  ["ExportModelSpec", "Same<K.ExportModelSpec, NonNullable<Parameters<typeof R.documents.exportModel>[1]>>"],
  ["ExportReportSpec", "Same<K.ExportReportSpec, Parameters<typeof R.documents.exportReport>[1]>"],
  ["ExportReportRead", "Same<K.ExportReportRead, ReturnType<typeof R.documents.exportReport>>"],
  ["SheetLayoutItemBox", "Same<K.SheetLayoutItemBox, R.SheetLayoutItemBox>"],
  ["InsertDisconnectSpec", "Same<K.InsertDisconnectSpec, R.InsertDisconnectSpec>"],
  ["InsertDisconnectResult", "Same<K.InsertDisconnectResult, R.InsertDisconnectResult>"],
  ["BatterySystemMode", "SameUnion<K.BatterySystemMode, R.BatterySystemMode>"],
  ["BatteryChemistry", "SameUnion<K.BatteryChemistry, R.BatteryChemistry>"],
  ["BatteryUpsStatus", "SameUnion<K.BatteryUpsStatus, R.BatteryUpsStatus>"],
  ["BatteryDutyPeriodSpec", "Same<K.BatteryDutyPeriodSpec, R.BatteryDutyPeriodSpec>"],
  ["BatteryUpsIeee485Spec", "Same<K.BatteryUpsIeee485Spec, R.BatteryUpsIeee485Spec>"],
  ["BatteryDutySectionResult", "Same<K.BatteryDutySectionResult, R.BatteryDutySectionResult>"],
  ["BatteryUpsIeee485Result", "Same<K.BatteryUpsIeee485Result, R.BatteryUpsIeee485Result>"],
  ["BatteryUpsIeee485CheckResult", 'Same<Omit<K.BatteryUpsIeee485CheckResult, "calculation">, Omit<R.BatteryUpsIeee485CheckResult, "calculation">>'],
  ["BatteryUpsIeee485BlockResult", "Same<K.BatteryUpsIeee485BlockResult, R.BatteryUpsIeee485BlockResult>"],
  ["CalloutMarkupSpec", "Same<K.CalloutMarkupSpec, R.CalloutMarkupSpec>"],
  ["ArrowMarkupSpec", "Same<K.ArrowMarkupSpec, R.ArrowMarkupSpec>"],
  ["CloudMarkupSpec", "Same<K.CloudMarkupSpec, R.CloudMarkupSpec>"],
  ["HighlightMarkupSpec", "Same<K.HighlightMarkupSpec, R.HighlightMarkupSpec>"],
  ["CommentMarkupSpec", "Same<K.CommentMarkupSpec, R.CommentMarkupSpec>"],
  ["AttachMarkupRevisionSpec", "Same<K.AttachMarkupRevisionSpec, R.AttachMarkupRevisionSpec>"],
  ["MarkupRevisionSpec", "Same<K.MarkupRevisionSpec, G.MarkupRevisionSpec>"],
  ["MarkupRevisionStatus", "SameUnion<K.MarkupRevisionStatus, G.MarkupRevisionStatus>"],
  ["OutfallReportOptions", "Same<K.OutfallReportOptions, R.OutfallReportOptions>"],
  ["OutfallReport", "Same<K.OutfallReport, R.OutfallReport>"],
  ["WaterHeaterSizingSpec", "Same<Parameters<typeof K.plumbing.waterHeaterSizing>[1], R.WaterHeaterSizingSpec>"],
  ["WaterHeaterSizingReport", 'Same<Omit<K.WaterHeaterSizingReport, "calculation">, Omit<R.WaterHeaterSizingReport, "calculation">>'],
  ["PlaceWaterHeaterSizingOptions", "Same<NonNullable<Parameters<typeof K.plumbing.placeWaterHeaterSizing>[4]>, R.PlaceWaterHeaterSizingOptions>"],
  ["MedgasZoneSpec", "Same<K.MedgasZoneSpec, R.MedgasZoneSpec>"],
  ["MedgasPipeSizingSpec", "Same<K.MedgasPipeSizingSpec, R.MedgasPipeSizingSpec>"],
  ["MedgasZoneSummary", "Same<K.MedgasZoneSummary, R.MedgasZoneSummary>"],
  ["MedgasTubeCandidate", "Same<K.MedgasTubeCandidate, R.MedgasTubeCandidate>"],
  ["MedgasPipeSizingDetail", "Same<K.MedgasPipeSizingDetail, R.MedgasPipeSizingDetail>"],
  ["MedgasPipeSizingResult", 'Same<Omit<K.MedgasPipeSizingResult, "calculation">, Omit<R.MedgasPipeSizingResult, "calculation">>'],
  ["MedgasPipeSizingBlockResult", "Same<K.MedgasPipeSizingBlockResult, R.MedgasPipeSizingBlockResult>"],
  ["OutfallAuditSummary", "Same<K.OutfallAuditSummary, R.OutfallAuditSummary>"],
  ["ServicesInLayoutPointsOptions", "Same<K.ServicesInLayoutPointsOptions, R.ServicesInLayoutPointsOptions>"],
  ["ServicesInLayoutPointRole", "SameUnion<K.ServicesInLayoutPointRole, R.ServicesInLayoutPointRole>"],
  ["ServicesInLayoutPointTrade", "SameUnion<K.ServicesInLayoutPointTrade, R.ServicesInLayoutPointTrade>"],
  ["ServicesInLayoutPoint", "Same<K.ServicesInLayoutPoint, R.ServicesInLayoutPoint>"],
  ["ServicesInLayoutPointSet", "Same<K.ServicesInLayoutPointSet, R.ServicesInLayoutPointSet>"],
  ["OutfallBranchAudit", "Same<K.OutfallBranchAudit, R.OutfallBranchAudit>"],
  ["OutfallReportFinding", "Same<K.OutfallReportFinding, R.OutfallReportFinding>"],
  ["PlanReadWall", "Same<K.PlanReadWall, G.PlanReadWall>"],
  ["PlanReadDoor", "Same<K.PlanReadDoor, G.PlanReadDoor>"],
  ["PlanReadWindow", "Same<K.PlanReadWindow, G.PlanReadWindow>"],
  ["PlanRead", "Same<K.PlanRead, G.PlanRead>"],
  ["PlanFrame", "Same<K.PlanFrame, G.PlanFrame>"],
  ["SafetyZoneFallHazardsSpec", "Same<K.SafetyZoneFallHazardsSpec, R.SafetyZoneFallHazardsSpec>"],
  ["ScriptSiteZone", "Same<K.ScriptSiteZone, R.ScriptSiteZone>"],
  ["StarterRuleEntry", "Same<K.StarterRuleEntry, R.StarterRuleEntry>"],
  ["StarterRuleTableItem", "Same<K.StarterRuleTableItem, R.StarterRuleTableItem>"],
  ["StarterRuleOverride", "Same<K.StarterRuleOverride, R.StarterRuleOverride>"],
  ["ResolveStarterRuleTableSpec", "Same<K.ResolveStarterRuleTableSpec, R.ResolveStarterRuleTableSpec>"],
  ["StarterRuleTableResolution", "Same<K.StarterRuleTableResolution, R.StarterRuleTableResolution>"],
  ["ApplyStarterRuleTableSpec", "Same<K.ApplyStarterRuleTableSpec, R.ApplyStarterRuleTableSpec>"],
  ["ApplyStarterRuleTableResult", "Same<K.ApplyStarterRuleTableResult, R.ApplyStarterRuleTableResult>"],
  ["SiteSummaryRiskBucket", "Same<K.SiteSummaryRiskBucket, R.SiteSummaryRiskBucket>"],
  ["SiteSummaryRiskRead", "Same<K.SiteSummaryRiskRead, R.SiteSummaryRiskRead>"],
  ["SiteSummaryRiskOption", 'Same<Pick<K.SiteSummarySheetSpec, "number" | "name" | "id" | "parcelId" | "showAmounts" | "units" | "refresh" | "risk">, Pick<R.SiteSummarySheetSpec, "number" | "name" | "id" | "parcelId" | "showAmounts" | "units" | "refresh" | "risk">>'],
  ["SiteSummarySheet", "Same<K.SiteSummarySheet, R.SiteSummarySheet>"],
  ["SetInstallStatusFromChecklistSpec", "Same<K.SetInstallStatusFromChecklistSpec, R.SetInstallStatusFromChecklistSpec>"],
  ["SetInstallStatusFromChecklistResult", "Same<K.SetInstallStatusFromChecklistResult, R.SetInstallStatusFromChecklistResult>"],
  ["BrandNeutralSpecDraftInput", "Same<K.BrandNeutralSpecDraftInput, G.BrandNeutralSpecDraftInput>"],
  ["BrandNeutralSpecDraft", "Same<K.BrandNeutralSpecDraft, G.BrandNeutralSpecDraft>"],
  ["SubstitutionCheckInput", 'Same<Omit<K.SubstitutionCheckInput, "proposed">, Omit<G.SubstitutionCheckInput, "proposed">>'],
  ["ProposedSubstituteInput", 'Same<Omit<K.ProposedSubstituteInput, "catalog">, Omit<G.ProposedSubstituteInput, "catalog">>'],
  ["ProposedConnectionInput", "Same<K.ProposedConnectionInput, G.ProposedConnectionInput>"],
  ["SubstitutionCheckResult", "Same<K.SubstitutionCheckResult, G.SubstitutionCheckResult>"],
  ["AnonymisedFactsOptions", "Same<K.AnonymisedFactsOptions, R.AnonymisedFactsOptions>"],
  ["AnonymisedFactsPayload", "Same<K.AnonymisedFactsPayload, R.AnonymisedFactsPayload>"],
  ["AnonymisedFactsReport", "Same<K.AnonymisedFactsReport, R.AnonymisedFactsReport>"],
  ["ConstructabilitySpec", "Same<K.ConstructabilitySpec, R.ConstructabilitySpec>"],
  ["ConstructabilityAreaBucket", "Same<K.ConstructabilityAreaBucket, R.ConstructabilityAreaBucket>"],
  ["ConstructabilityAreaUnlocated", "Same<K.ConstructabilityAreaUnlocated, R.ConstructabilityAreaUnlocated>"],
  ["ConstructabilityAreaRisk", "Same<K.ConstructabilityAreaRisk, R.ConstructabilityAreaRisk>"],
  ["ConstructabilityReview", "Same<K.ConstructabilityReview, R.ConstructabilityReview>"],
  ["PlanCrop", "Same<K.PlanCrop, G.PlanCrop>"],
  ["PlanControl", "Same<K.PlanControl, G.PlanControl>"],
  ["PlanSetEntrySpec", "Same<K.PlanSetEntrySpec, G.PlanSetEntrySpec>"],
  ["PlanSetSpec", "Same<K.PlanSetSpec, G.PlanSetSpec>"],
  ["PlanGridResidual", "Same<K.PlanGridResidual, G.PlanGridResidual>"],
  ["PlanLevelCounts", "Same<K.PlanLevelCounts, G.PlanLevelCounts>"],
  ["PlanSetLevelRead", "Same<K.PlanSetLevelRead, G.PlanSetLevelRead>"],
  ["PlanSetSummary", "Same<K.PlanSetSummary, G.PlanSetSummary>"],
  ["PlanWallStackComparison", "Same<K.PlanWallStackComparison, G.PlanWallStackComparison>"],
  ["PlanAdjacentLevelAlignment", "Same<K.PlanAdjacentLevelAlignment, G.PlanAdjacentLevelAlignment>"],
  ["PlanVerticalAlignmentReport", "Same<K.PlanVerticalAlignmentReport, G.PlanVerticalAlignmentReport>"],
  ["PlanSetRead", "Same<K.PlanSetRead, G.PlanSetRead>"],
  ["ProgressVsBaselineSpec", "Same<K.ProgressVsBaselineSpec, R.ProgressVsBaselineSpec>"],
  ["ProgressVsBaselineResult", "Same<K.ProgressVsBaselineResult, R.ProgressVsBaselineResult>"],
  ["ReadPlanFrame", "Same<K.ReadPlanFrame, R.ReadPlanFrame>"],
  ["PlanReadNearestLabel", "Same<K.PlanReadNearestLabel, R.PlanReadNearestLabel>"],
  ["PlanReadTag", "Same<K.PlanReadTag, R.PlanReadTag>"],
  ["PlanReadTags", "Same<K.PlanReadTags, R.PlanReadTags>"],
  ["PlanReadFixtureTagMatch", "Same<K.PlanReadFixtureTagMatch, R.PlanReadFixtureTagMatch>"],
  ["PlanReadFixture", "Same<K.PlanReadFixture, R.PlanReadFixture>"],
  ["PlanReadFixtures", "Same<K.PlanReadFixtures, R.PlanReadFixtures>"],
  ["PlanReadSummary", "Same<K.PlanReadSummary, R.PlanReadSummary>"],
  ["RegisteredPlanReport", "Same<K.RegisteredPlanReport, ReturnType<typeof R.documents.readPlan>>"],
  ["WallSlabContactSpec", "Same<K.WallSlabContactSpec, R.WallSlabContactSpec>"],
  ["WallSlabContactRequirementSpec", "Same<K.WallSlabContactRequirementSpec, R.WallSlabContactRequirementSpec>"],
  ["WallSlabContactReport", "Same<K.WallSlabContactReport, R.WallSlabContactReport>"],
  ["WallSlabContactItem", "Same<K.WallSlabContactItem, R.WallSlabContactItem>"],
  ["LightningNfpa780Spec", "Same<K.LightningNfpa780Spec, R.LightningNfpa780Spec>"],
  ["LightningNfpa780BlockSpec", "Same<K.LightningNfpa780BlockSpec, R.LightningNfpa780BlockSpec>"],
  ["LightningNfpa780Block", "Same<K.LightningNfpa780Block, R.LightningNfpa780Block>"],
  ["FirePumpNfpa20Spec", "Same<Parameters<typeof K.plumbing.firePumpNfpa20>[1], R.FirePumpNfpa20Spec>"],
  ["FirePumpNfpa20FlowTestSpec", "Same<K.FirePumpNfpa20FlowTestSpec, R.FirePumpNfpa20FlowTestSpec>"],
  ["FirePumpNfpa20Result", "Same<K.FirePumpNfpa20Result, R.FirePumpNfpa20Result>"],
  ["FirePumpNfpa20CheckResult", 'Same<Omit<K.FirePumpNfpa20CheckResult, "calculation">, Omit<R.FirePumpNfpa20CheckResult, "calculation">>'],
  ["FirePumpNfpa20BlockResult", "Same<ReturnType<typeof K.plumbing.firePumpNfpa20Block>, R.FirePumpNfpa20BlockResult>"],
  ["PrvWaterHammerPipeMaterial", "SameUnion<K.PrvWaterHammerPipeMaterial, R.PrvWaterHammerPipeMaterial>"],
  ["PrvWaterHammerSpec", "Same<K.PrvWaterHammerSpec, R.PrvWaterHammerSpec>"],
  ["PrvWaterHammerBlockSpec", "Same<K.PrvWaterHammerBlockSpec, R.PrvWaterHammerBlockSpec>"],
  ["PrvWaterHammerBlock", "Same<K.PrvWaterHammerBlock, R.PrvWaterHammerBlock>"],
  ["DhwRecircSegmentSpec", "Same<K.DhwRecircSegmentSpec, R.DhwRecircSegmentSpec>"],
  ["DhwRecircSpec", "Same<K.DhwRecircSpec, R.DhwRecircSpec>"],
  ["DhwRecircBlockSpec", "Same<K.DhwRecircBlockSpec, R.DhwRecircBlockSpec>"],
  ["DhwRecircBlock", "Same<K.DhwRecircBlock, R.DhwRecircBlock>"],
  ["SumpEjectorPumpSpec", "Same<K.SumpEjectorPumpSpec, R.SumpEjectorPumpSpec>"],
  ["SumpEjectorPumpResult", "Same<K.SumpEjectorPumpResult, R.SumpEjectorPumpResult>"],
  ["SumpComplianceCheckOutput", "Same<K.SumpComplianceCheckOutput, R.SumpComplianceCheckOutput>"],
  ["SumpEjectorPumpBlockSpec", "Same<K.SumpEjectorPumpBlockSpec, R.SumpEjectorPumpBlockSpec>"],
  ["SumpEjectorPumpBlockResult", "Same<K.SumpEjectorPumpBlockResult, R.SumpEjectorPumpBlockResult>"],
  ["RoadwaySightDistanceSpec", "Same<K.RoadwaySightDistanceSpec, R.RoadwaySightDistanceSpec>"],
  ["RoadwayVerticalCurveSpec", "Same<K.RoadwayVerticalCurveSpec, R.RoadwayVerticalCurveSpec>"],
  ["RoadwayHorizontalCurveSpec", "Same<K.RoadwayHorizontalCurveSpec, R.RoadwayHorizontalCurveSpec>"],
  ["RoadwaySightDistanceDetail", "Same<K.RoadwaySightDistanceDetail, R.RoadwaySightDistanceDetail>"],
  ["RoadwaySightDistanceCheckResult", 'Same<Omit<K.RoadwaySightDistanceCheckResult, "calculation">, Omit<R.RoadwaySightDistanceCheckResult, "calculation">>'],
  ["RoadwaySightDistanceBlockResult", "Same<K.RoadwaySightDistanceBlockResult, R.RoadwaySightDistanceBlockResult>"],
  ["CivilDeepFoundationType", "SameUnion<K.CivilDeepFoundationType, R.CivilDeepFoundationType>"],
  ["CivilSoilLayerType", "SameUnion<K.CivilSoilLayerType, R.CivilSoilLayerType>"],
  ["CivilFoundationDesignMethod", "SameUnion<K.CivilFoundationDesignMethod, R.CivilFoundationDesignMethod>"],
  ["CivilSoilLayerSpec", "Same<K.CivilSoilLayerSpec, R.CivilSoilLayerSpec>"],
  ["CivilPileGroupSpec", "Same<K.CivilPileGroupSpec, R.CivilPileGroupSpec>"],
  ["CivilDeepFoundationPileSpec", "Same<K.CivilDeepFoundationPileSpec, R.CivilDeepFoundationPileSpec>"],
  ["CivilDeepFoundationPileBlockSpec", "Same<K.CivilDeepFoundationPileBlockSpec, R.CivilDeepFoundationPileBlockSpec>"],
  ["CivilDeepFoundationPileBlock", "Same<K.CivilDeepFoundationPileBlock, R.CivilDeepFoundationPileBlock>"],
  ["CivilWeirOrificeStageType", "SameUnion<K.CivilWeirOrificeStageType, R.CivilWeirOrificeStageType>"],
  ["CivilWeirOrificeStageSpec", "Same<K.CivilWeirOrificeStageSpec, R.CivilWeirOrificeStageSpec>"],
  ["CivilWeirOrificeSpillwaySpec", "Same<K.CivilWeirOrificeSpillwaySpec, R.CivilWeirOrificeSpillwaySpec>"],
  ["CivilWeirOrificeSpillwayBlockSpec", "Same<K.CivilWeirOrificeSpillwayBlockSpec, R.CivilWeirOrificeSpillwayBlockSpec>"],
  ["CivilWeirOrificeSpillwayBlock", "Same<K.CivilWeirOrificeSpillwayBlock, R.CivilWeirOrificeSpillwayBlock>"],
  ["AcidNeutralizationSpec", "Same<K.AcidNeutralizationSpec, R.AcidNeutralizationSpec>"],
  ["AcidNeutralizationResult", "Same<K.AcidNeutralizationResult, R.AcidNeutralizationResult>"],
  ["AcidNeutralizationBlockSpec", "Same<K.AcidNeutralizationBlockSpec, R.AcidNeutralizationBlockSpec>"],
  ["AcidNeutralizationBlockResult", "Same<K.AcidNeutralizationBlockResult, R.AcidNeutralizationBlockResult>"],
  ["ErvPsychrometricSizingSpec", "Same<Parameters<typeof K.mechanical.ervPsychrometricSizing>[1], R.ErvPsychrometricSizingSpec>"],
  ["ErvPsychrometricSizingResult", 'Same<Omit<K.ErvPsychrometricSizingResult, "calculation">, Omit<R.ErvPsychrometricSizingResult, "calculation">>'],
  ["ErvPsychrometricBlockResult", "Same<ReturnType<typeof K.mechanical.ervPsychrometricBlock>, R.ErvPsychrometricBlockResult>"],
  ["KitchenHoodType", "SameUnion<K.KitchenHoodType, R.KitchenHoodType>"],
  ["KitchenCookingDuty", "SameUnion<K.KitchenCookingDuty, R.KitchenCookingDuty>"],
  ["KitchenHoodExhaustSpec", "Same<K.KitchenHoodExhaustSpec, R.KitchenHoodExhaustSpec>"],
  ["KitchenHoodBlockSpec", "Same<K.KitchenHoodBlockSpec, R.KitchenHoodBlockSpec>"],
  ["KitchenHoodBlock", "Same<K.KitchenHoodBlock, R.KitchenHoodBlock>"],
  ["CleanroomIsoClass", "SameUnion<K.CleanroomIsoClass, R.CleanroomIsoClass>"],
  ["CleanroomIso14644Spec", "Same<K.CleanroomIso14644Spec, R.CleanroomIso14644Spec>"],
  ["CleanroomIso14644BlockSpec", "Same<K.CleanroomIso14644BlockSpec, R.CleanroomIso14644BlockSpec>"],
  ["CleanroomIso14644Block", "Same<K.CleanroomIso14644Block, R.CleanroomIso14644Block>"],
  ["StairwellWallLeakageClass", "SameUnion<K.StairwellWallLeakageClass, R.StairwellWallLeakageClass>"],
  ["StairwellPressurizationSpec", "Same<K.StairwellPressurizationSpec, R.StairwellPressurizationSpec>"],
  ["StairwellPressurizationBlockSpec", "Same<K.StairwellPressurizationBlockSpec, R.StairwellPressurizationBlockSpec>"],
  ["StairwellPressurizationBlock", "Same<K.StairwellPressurizationBlock, R.StairwellPressurizationBlock>"],
  ["Ashrae15RefrigerantRclSpec", "Same<K.Ashrae15RefrigerantRclSpec, R.Ashrae15RefrigerantRclSpec>"],
  ["Ashrae15RefrigerantRclBlockSpec", "Same<K.Ashrae15RefrigerantRclBlockSpec, R.Ashrae15RefrigerantRclBlockSpec>"],
  ["Ashrae15RefrigerantRclBlock", "Same<K.Ashrae15RefrigerantRclBlock, R.Ashrae15RefrigerantRclBlock>"],
];

describe("kitDeclarations() types the helpers' options and results (#289)", () => {
  it("a script that uses them correctly type-checks", () => {
    const found = typeCheck(new Map([[KIT, kitDeclarations()], ["/ex/ok.ts", USES_OK]])).filter((f) => f.file === "/ex/ok.ts");
    expect(found).toEqual([]);
  }, 120_000);

  it("types the pinned pump rating and distinguishes measured evidence from tested coverage", () => {
    const script = `import { defineScript, documents, type PinnedComponentCatalog } from "@permitzip/bim-script";
declare const pump: PinnedComponentCatalog;
export default defineScript({
  kind: "layout", reads: {}, parameters: {},
  run(ctx) {
    const review = documents.reviewComponentRatings(pump, {
      variantId: "P-1", purpose: "design_comparison", metrics: ["liquid_delivery"],
      conditions: { mode: "delivery", ambient: { value: 20, unit: "degC" }, inletTemperature: null,
        pressure: { value: 8200000, unit: "Pa" } },
    });
    const digest: string = review.catalog.digest;
    const requestedPa: number | null = review.conditions.pressurePa;
    ctx.report("Source", { digest, revision: review.catalog.revision, variant: review.variant.modelVariant,
      purpose: review.purpose, requestedPa, limits: review.limits });
    for (const field of review.fields) {
      for (const row of field.evidence) {
        const lowPa: number | undefined = row.extent?.pressurePa?.lower;
        ctx.report("Measured", { basis: row.basis, lowPa, source: row.source.sourceLine });
      }
      for (const row of field.coverage) {
        const samplePa: number | null = row.sample.pressurePa;
        const highPa: number | undefined = row.extent?.pressurePa?.upper;
        ctx.report("Tested point", { samplePa, highPa, match: row.match, measured: row.range.typical,
          uncertainty: row.uncertainty?.value, unit: row.range.unit });
        // @ts-expect-error Sample pressure has already been normalized to Pa.
        const pressure: number = row.sample.pressurePa.value;
      }
    }
  },
});
`;
    const file = "/ex/pump-rating.ts";
    const found = typeCheck(new Map([[KIT, kitDeclarations()], [file, script]])).filter((f) => f.file === file);
    expect(found).toEqual([]);
  }, 120_000);

  it("a script that passes unknown options or reads unknown fields fails the type check, line by line", () => {
    const found = typeCheck(new Map([[KIT, kitDeclarations()], ["/ex/wrong.ts", USES_WRONG]])).filter((f) => f.file === "/ex/wrong.ts");
    expect(found.map((f) => f.line)).toEqual([8, 9, 10, 11]);
  }, 120_000);

  it("each declared shape has the runtime's fields and optionality", () => {
    const declared = kitDeclarations().replace('declare module "@permitzip/bim-script"', 'declare module "@kit/declared"');
    // A real path inside the repo so "@permitzip/*" and relative imports resolve to the packages' sources.
    const drift = slash(join(__dirname, "__declared-vs-runtime-289__.ts"));
    const source = `import type * as K from "@kit/declared";
import type * as R from "@permitzip/bim-script";
import type * as G from "@permitzip/bim-kernel";
import type * as L from "@permitzip/bim-library";
import type * as U from "@permitzip/bim-units";

/** The runtime type as the declarations spell it: ids are plain strings, a Measure's kind is a string. */
type Unbrand<T> = T extends G.ElementId ? string
  : T extends string | number | boolean | bigint | symbol | null | undefined ? T
  : T extends U.Measure ? K.Measure
  // Mapped, so a point stays three numbers rather than a list of them.
  : T extends readonly unknown[] ? { readonly [P in keyof T]: Unbrand<T[P]> }
  : T extends object ? { [P in keyof T]: Unbrand<T[P]> }
  : T;
type RequiredKeys<T> = { [P in keyof T]-?: {} extends Pick<T, P> ? never : P }[keyof T];
/** Same keys, same optional keys, and each side accepts the other (brands aside). */
type Same<D, Rt> =
  [Exclude<keyof D, keyof Rt>] extends [never]
    ? [Exclude<keyof Rt, keyof D>] extends [never]
      ? [Exclude<RequiredKeys<Rt>, RequiredKeys<D>>] extends [never]
        ? [Exclude<RequiredKeys<D>, RequiredKeys<Rt>>] extends [never]
          ? [Unbrand<Rt>] extends [D]
            ? [D] extends [Unbrand<Rt>] ? true : "declared type is wider than the runtime type"
            : "runtime type is not assignable to the declared type"
          : ["declared required but optional at runtime", Exclude<RequiredKeys<D>, RequiredKeys<Rt>>]
        : ["required at runtime but optional in the declaration", Exclude<RequiredKeys<Rt>, RequiredKeys<D>>]
      : ["missing from the declaration", Exclude<keyof Rt, keyof D>]
    : ["declared but not at runtime", Exclude<keyof D, keyof Rt>];
type SameUnion<D, Rt> = [D] extends [Rt] ? ([Rt] extends [D] ? true : "runtime has a value the declaration lacks") : "declared a value the runtime lacks";

${CHECKS.map(([name, check]) => `export const ${name}: ${check} = true;`).join("\n")}
`;
    const first = source.split("\n").findIndex((l) => l.startsWith("export const ")) + 1;
    const found = typeCheck(new Map([["/kit/declared.d.ts", declared], [drift, source]]), { rootsOnly: true });
    // Name the check each finding belongs to: one check per line.
    expect(found.map((f) => `${CHECKS[f.line - first]?.[0] ?? "?"}: ${f.text}`)).toEqual([]);
  }, 120_000);
});
