import { geometryAt } from "@permitzip/bim-kernel";
import { assetParameters, mastDetails, signalDetails, turnoutDetails } from "./asset-settings";
import {
  asElementId,
  draftElements,
  evaluateAlignmentFrame,
  finish,
  guard,
  lengthText,
  refuse,
  TrackedReader,
  unitSystemOf,
  type BimElement,
  type ExecuteResult,
  type ModelState,
  type PackCommand,
} from "@permitzip/bim-kernel";
import {
  alignment3dLengthMm,
  type PackCommandDef,
  type SweptDiskPath,
} from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { sampleWireSpan } from "./wire-geometry";
import { wireSettings } from "./wire-settings";
import {
  storedRailElement,
  buildClearanceMesh,
  trackBody,
  ballastQuantity,
  clearanceSettings,
  decodeRailSignalingAsset,
  findAlignmentSpec,
  oleWireLengthM,
  signalingCategorySchema,
  signalingClass,
  trackQuantities,
  type RailClearanceEnvelopeRecord,
  type RailOleStructureRecord,
  type RailOleWireRecord,
  type RailSignalingAssetRecord,
  type RailTrackCorridorRecord,
  type RailTurnoutRecord,
} from "./elements";
import { RAIL_CLASS, RAIL_COMMAND, RAIL_KIND, RAIL_PARAM } from "./ids";

const metaSchema = z
  .object({
    assetId: z.string().trim().min(1).max(120).optional(),
    uniclassCode: z.string().trim().min(1).max(60).optional(),
    elrCode: z.string().trim().min(1).max(32).optional(),
    trackId: z.string().trim().min(1).max(40).optional(),
    designLifeYears: z.number().finite().positive().optional(),
    requireAssetData: z.boolean().optional(),
  })
  .strict()
  .optional();

const createTrackCorridorSchema = z
  .object({
    type: z.literal(RAIL_COMMAND.createTrackCorridor),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    name: z.string().trim().min(1).max(160),
    alignmentId: z.string().trim().min(1),
    startDistanceMm: z.number().finite().min(0),
    endDistanceMm: z.number().finite().positive(),
    gaugeMm: z.number().finite().min(600).max(2000).default(1435),
    railProfile: z.enum(["UIC60", "54E1", "115RE", "136RE", "BS113A", "60E2"]).default("UIC60"),
    trackForm: z.enum(["ballasted", "slab", "embedded"]).default("ballasted"),
    designSpeedKmh: z.number().finite().min(10).max(500).default(250),
    maxCantDeficiencyMm: z.number().finite().min(20).max(250).default(110),
    sleeperSpacingMm: z.number().finite().min(400).max(1000).default(600),
    ballastDepthMm: z.number().finite().min(150).max(800).default(350),
    ballastTopWidthMm: z.number().finite().min(2500).max(6000).default(3600),
    ballastSlopeRatio: z.number().finite().min(1).max(3).default(1.5),
    stepMm: z.number().finite().min(1000).max(20_000).default(5000),
    meta: metaSchema,
  })
  .strict();

const placeTurnoutSchema = z
  .object({
    type: z.literal(RAIL_COMMAND.placeTurnout),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    mark: z.string().trim().min(1).max(80),
    ...turnoutDetails.shape,
    turnoutType: turnoutDetails.shape.turnoutType.default("simple"),
    hand: turnoutDetails.shape.hand.default("right"),
    frogRatio: turnoutDetails.shape.frogRatio.default("1:18.5"),
    lengthMm: turnoutDetails.shape.lengthMm.default(45_000),
    alignmentId: z.string().trim().min(1),
    distanceAlongMm: z.number().finite().min(0),
    branchAlignmentId: z.string().trim().min(1).optional(),
    meta: metaSchema,
  })
  .strict();

const placeOleStructureSchema = z
  .object({
    type: z.literal(RAIL_COMMAND.placeOleStructure),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    mark: z.string().trim().min(1).max(80),
    ...mastDetails.shape,
    structureType: mastDetails.shape.structureType.default("single_mast"),
    voltageKv: mastDetails.shape.voltageKv.default(25),
    mastHeightMm: mastDetails.shape.mastHeightMm.default(7800),
    foundationType: mastDetails.shape.foundationType.default("piled"),
    alignmentId: z.string().trim().min(1),
    distanceAlongMm: z.number().finite().min(0),
    offsetLateralMm: z.number().finite().default(3100),
    offsetVerticalMm: z.number().finite().default(-400),
    mastWidthMm: z.number().finite().min(150).max(800).default(320),
    meta: metaSchema,
  })
  .strict();

const createOleWireSpanSchema = z
  .object({
    type: z.literal(RAIL_COMMAND.createOleWireSpan),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    name: z.string().trim().min(1).max(160),
    alignmentId: z.string().trim().min(1),
    startDistanceMm: z.number().finite().min(0),
    endDistanceMm: z.number().finite().positive(),
    contactHeightMm: wireSettings.shape.contactHeightMm.default(5080),
    systemHeightMm: wireSettings.shape.systemHeightMm.default(1400),
    staggerMm: wireSettings.shape.staggerMm.default(200),
    maxStaggerMm: wireSettings.shape.maxStaggerMm.default(300),
    minContactHeightMm: wireSettings.shape.minContactHeightMm.default(4700),
    maxContactHeightMm: wireSettings.shape.maxContactHeightMm.default(5800),
    mastSpacingMm: wireSettings.shape.mastSpacingMm.default(50_000),
    dropperSpacingMm: z.number().finite().min(3000).max(15_000).default(9000),
    catenarySagMm: z.number().finite().min(0).max(800).default(250),
    contactWireDiameterMm: z.number().finite().min(8).max(25).default(14),
    catenaryWireDiameterMm: z.number().finite().min(8).max(25).default(12),
    meta: metaSchema,
  })
  .strict();

const placeSignalingAssetSchema = z
  .object({
    type: z.literal(RAIL_COMMAND.placeSignalingAsset),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    mark: z.string().trim().min(1).max(80),
    category: signalingCategorySchema,
    ...signalDetails.shape,
    alignmentId: z.string().trim().min(1),
    distanceAlongMm: z.number().finite().min(0),
    offsetLateralMm: z.number().finite().default(0),
    offsetVerticalMm: z.number().finite().default(0),
    widthMm: z.number().finite().positive().default(450),
    depthMm: z.number().finite().positive().default(450),
    heightMm: z.number().finite().positive().default(600),
    meta: metaSchema,
  })
  .strict();

const moveSignalingAssetSchema = placeSignalingAssetSchema.pick({ id: true, distanceAlongMm: true })
  .extend({ type: z.literal(RAIL_COMMAND.moveSignalingAsset) });

const createClearanceEnvelopeSchema = z
  .object({
    type: z.literal(RAIL_COMMAND.createClearanceEnvelope),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    name: z.string().trim().min(1).max(160),
    alignmentId: z.string().trim().min(1),
    startDistanceMm: z.number().finite().min(0),
    endDistanceMm: z.number().finite().positive(),
    gaugeStandard: clearanceSettings.shape.gaugeStandard.default("UIC_GC"),
    halfWidthMm: clearanceSettings.shape.halfWidthMm.default(1645),
    heightMm: clearanceSettings.shape.heightMm.default(4650),
    bogieCentersMm: clearanceSettings.shape.bogieCentersMm.default(17_500),
    lateralMarginMm: clearanceSettings.shape.lateralMarginMm.default(150),
    verticalMarginMm: clearanceSettings.shape.verticalMarginMm.default(150),
    stepMm: clearanceSettings.shape.stepMm.default(5000),
    meta: metaSchema,
  })
  .strict();

function requireLevel(working: Record<string, BimElement>, levelId: string): void {
  const lv = working[levelId];
  if (!lv || lv.kind !== "level") refuse("invalid_value", `Level "${levelId}" does not exist.`);
}

function requireAlignment(working: Record<string, BimElement>, alignmentId: string, stationMm: number) {
  const spec = findAlignmentSpec(working, alignmentId);
  if (!spec) refuse("invalid_value", `Alignment "${alignmentId}" does not exist or has no horizontal alignmentSpec.`);
  if (stationMm > alignment3dLengthMm(spec)) refuse("invalid_value", "The distance exceeds the alignment length.", [asElementId(alignmentId)]);
  return spec;
}

function freshId(working: Readonly<Record<string, BimElement>>, raw: string) {
  const id = asElementId(raw);
  if (working[id]) refuse("invalid_value", "Element id " + raw + " is already in use.", [id]);
  return id;
}

function execCreateTrackCorridor(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = createTrackCorridorSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RAIL_COMMAND.createTrackCorridor}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  if (d.endDistanceMm <= d.startDistanceMm) refuse("invalid_value", "endDistanceMm must exceed startDistanceMm.");

  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const alignment = requireAlignment(working, d.alignmentId, d.endDistanceMm);

  const { trackLengthM, railSteelKg, sleeperCount } = trackQuantities(
    d.endDistanceMm - d.startDistanceMm, d.railProfile, d.trackForm, d.sleeperSpacingMm,
  );
  if (!trackLengthM) refuse("invalid_value", "The track length rounds to zero in the schedule.");

  const body = trackBody(d, alignment);
  if (!body) refuse("invalid_value", "Track bed and both rails must form complete sweeps.");
  const ballastVolumeM3 = ballastQuantity(d, trackLengthM);

  const rec: RailTrackCorridorRecord = {
    id,
    kind: RAIL_KIND.trackCorridor,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: RAIL_CLASS.trackCorridor,
    values: {
      [RAIL_PARAM.gaugeMm]: d.gaugeMm,
      [RAIL_PARAM.trackForm]: d.trackForm,
      [RAIL_PARAM.startDistanceMm]: d.startDistanceMm,
      [RAIL_PARAM.endDistanceMm]: d.endDistanceMm,
      [RAIL_PARAM.sleeperSpacingMm]: d.sleeperSpacingMm,
      [RAIL_PARAM.designSpeedKmh]: d.designSpeedKmh,
      [RAIL_PARAM.railProfile]: d.railProfile,
      [RAIL_PARAM.trackLengthM]: trackLengthM,
      [RAIL_PARAM.railSteelKg]: railSteelKg,
      [RAIL_PARAM.sleeperCount]: sleeperCount,
      [RAIL_PARAM.ballastVolumeM3]: ballastVolumeM3,
      [RAIL_PARAM.ballastDepthMm]: d.ballastDepthMm,
      [RAIL_PARAM.ballastTopWidthMm]: d.ballastTopWidthMm,
      [RAIL_PARAM.ballastSlopeRatio]: d.ballastSlopeRatio,
      [RAIL_PARAM.maxCantDeficiencyMm]: d.maxCantDeficiencyMm,
      [RAIL_PARAM.stepMm]: d.stepMm,
      ...(d.meta?.assetId ? { [RAIL_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [RAIL_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    railTrack: {
      name: d.name,
      alignmentId: d.alignmentId,
      startDistanceMm: d.startDistanceMm,
      endDistanceMm: d.endDistanceMm,
      gaugeMm: d.gaugeMm,
      railProfile: d.railProfile,
      trackForm: d.trackForm,
      designSpeedKmh: d.designSpeedKmh,
      maxCantDeficiencyMm: d.maxCantDeficiencyMm,
      sleeperSpacingMm: d.sleeperSpacingMm,
      ballastDepthMm: d.ballastDepthMm,
      ballastTopWidthMm: d.ballastTopWidthMm,
      ballastSlopeRatio: d.ballastSlopeRatio,
      trackLengthM,
      railSteelKg,
      sleeperCount,
      ballastVolumeM3,
      stepMm: d.stepMm,
      ...body,
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = storedRailElement(rec);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Created ${d.trackForm} track corridor "${d.name}" (${trackLengthM} m, ${d.railProfile}, ${railSteelKg} kg rail steel).`],
  });
}

function execPlaceTurnout(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = placeTurnoutSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RAIL_COMMAND.placeTurnout}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const alignment = requireAlignment(working, d.alignmentId, d.distanceAlongMm);
  const frame = evaluateAlignmentFrame(alignment, d.distanceAlongMm);

  const rec: RailTurnoutRecord = {
    id,
    kind: RAIL_KIND.turnout,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: RAIL_CLASS.turnout,
    values: {
      ...assetParameters(turnoutDetails, d),
      mark: d.mark,
      ...(d.meta?.assetId ? { [RAIL_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [RAIL_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    railTurnout: {
      mark: d.mark,
      turnoutType: d.turnoutType,
      hand: d.hand,
      frogRatio: d.frogRatio,
      divergingRadiusMm: d.divergingRadiusMm,
      lengthMm: d.lengthMm,
      ...(d.switchBladeLengthMm !== undefined ? { switchBladeLengthMm: d.switchBladeLengthMm } : {}),
      ...(d.maxDivergingSpeedKmh !== undefined ? { maxDivergingSpeedKmh: d.maxDivergingSpeedKmh } : {}),
      ...(d.branchAlignmentId ? { branchAlignmentId: d.branchAlignmentId } : {}),
      linearPlacement: { alignmentId: d.alignmentId, distanceAlongMm: d.distanceAlongMm },
      xMm: frame.origin.x,
      yMm: frame.origin.y,
      zMm: frame.origin.z,
      headingRad: frame.directionRad,
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = storedRailElement(rec);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Placed ${d.hand}-hand ${d.frogRatio} turnout "${d.mark}" at s=${(d.distanceAlongMm / 1000).toFixed(1)} m.`],
  });
}

function execPlaceOleStructure(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = placeOleStructureSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RAIL_COMMAND.placeOleStructure}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const alignment = requireAlignment(working, d.alignmentId, d.distanceAlongMm);
  const frame = evaluateAlignmentFrame(alignment, d.distanceAlongMm, {
    lateralOffsetMm: d.offsetLateralMm,
    verticalOffsetMm: d.offsetVerticalMm,
  });

  const rec: RailOleStructureRecord = {
    id,
    kind: RAIL_KIND.oleStructure,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: RAIL_CLASS.oleStructure,
    values: {
      ...assetParameters(mastDetails, d),
      mark: d.mark,
      ...(d.meta?.assetId ? { [RAIL_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [RAIL_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    railOle: {
      mark: d.mark,
      structureType: d.structureType,
      voltageKv: d.voltageKv,
      mastHeightMm: d.mastHeightMm,
      ...(d.cantileverArmMm !== undefined ? { cantileverArmMm: d.cantileverArmMm } : {}),
      foundationType: d.foundationType,
      linearPlacement: {
        alignmentId: d.alignmentId,
        distanceAlongMm: d.distanceAlongMm,
        offsetLateralMm: d.offsetLateralMm,
        offsetVerticalMm: d.offsetVerticalMm,
      },
      xMm: frame.origin.x,
      yMm: frame.origin.y,
      baseZMm: frame.origin.z,
      mastWidthMm: d.mastWidthMm,
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = storedRailElement(rec);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Placed ${d.voltageKv} kV OLE ${d.structureType} "${d.mark}" at s=${(d.distanceAlongMm / 1000).toFixed(1)} m (offset ${lengthText(d.offsetLateralMm, unitSystemOf(model))}).`],
  });
}

function execCreateOleWireSpan(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = createOleWireSpanSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RAIL_COMMAND.createOleWireSpan}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  if (d.endDistanceMm <= d.startDistanceMm) refuse("invalid_value", "endDistanceMm must exceed startDistanceMm.");
  if (d.minContactHeightMm > d.maxContactHeightMm) refuse("invalid_value", "Minimum contact height exceeds maximum.");
  // The maximum sag occurs at midspan even when no dropper is sampled there.
  // Require clearance between the two wire surfaces, not just their axes.
  const radiiMm = (d.contactWireDiameterMm + d.catenaryWireDiameterMm) / 2;
  if (d.systemHeightMm - d.catenarySagMm <= radiiMm) {
    refuse("invalid_value", "Catenary sag must leave clearance above the contact wire at midspan.");
  }

  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const alignment = requireAlignment(working, d.alignmentId, d.endDistanceMm);

  const span = sampleWireSpan(alignment, d);
  if (!span) refuse("invalid_value", "The wire span cannot be sampled on this alignment.");
  const { contactPts, catenaryPts, dropperPaths } = span;
  const paths: SweptDiskPath[] = [
    { radiusMm: d.contactWireDiameterMm / 2, pointsMm: contactPts },
    { radiusMm: d.catenaryWireDiameterMm / 2, pointsMm: catenaryPts },
    ...dropperPaths,
  ];
  const wireLengthM = oleWireLengthM(paths.slice(0, 2));

  const rec: RailOleWireRecord = {
    id,
    kind: RAIL_KIND.oleWire,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: RAIL_CLASS.oleContactWire,
    values: {
      [RAIL_PARAM.wireLengthM]: wireLengthM,
      ...(d.meta?.assetId ? { [RAIL_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [RAIL_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    railWire: {
      name: d.name,
      alignmentId: d.alignmentId,
      startDistanceMm: d.startDistanceMm,
      endDistanceMm: d.endDistanceMm,
      contactHeightMm: d.contactHeightMm,
      systemHeightMm: d.systemHeightMm,
      staggerMm: d.staggerMm,
      maxStaggerMm: d.maxStaggerMm,
      minContactHeightMm: d.minContactHeightMm,
      maxContactHeightMm: d.maxContactHeightMm,
      mastSpacingMm: d.mastSpacingMm,
      dropperSpacingMm: d.dropperSpacingMm,
      catenarySagMm: d.catenarySagMm,
      contactWireDiameterMm: d.contactWireDiameterMm,
      catenaryWireDiameterMm: d.catenaryWireDiameterMm,
      wireLengthM,
      paths,
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = storedRailElement(rec);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Created OLE contact + catenary wire span "${d.name}" (${wireLengthM} m total wire, stagger ±${lengthText(d.staggerMm, unitSystemOf(model))}, ${dropperPaths.length} droppers).`],
  });
}

function execPlaceSignalingAsset(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = placeSignalingAssetSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RAIL_COMMAND.placeSignalingAsset}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const alignment = requireAlignment(working, d.alignmentId, d.distanceAlongMm);
  const frame = evaluateAlignmentFrame(alignment, d.distanceAlongMm, {
    lateralOffsetMm: d.offsetLateralMm,
    verticalOffsetMm: d.offsetVerticalMm,
  });

  const classId = signalingClass[d.category];

  const rec: RailSignalingAssetRecord = {
    id,
    kind: RAIL_KIND.signalingAsset,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId,
    values: {
      ...assetParameters(signalDetails, d),
      mark: d.mark,
      ...(d.meta?.assetId ? { [RAIL_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [RAIL_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    railSignal: {
      mark: d.mark,
      category: d.category,
      ...(d.aspectOrModel ? { aspectOrModel: d.aspectOrModel } : {}),
      linearPlacement: {
        alignmentId: d.alignmentId,
        distanceAlongMm: d.distanceAlongMm,
        offsetLateralMm: d.offsetLateralMm,
        offsetVerticalMm: d.offsetVerticalMm,
      },
      xMm: frame.origin.x,
      yMm: frame.origin.y,
      zMm: frame.origin.z,
      widthMm: d.widthMm,
      depthMm: d.depthMm,
      heightMm: d.heightMm,
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = storedRailElement(rec);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Placed ${d.category} "${d.mark}" at s=${(d.distanceAlongMm / 1000).toFixed(1)} m.`],
  });
}

function execMoveSignalingAsset(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = moveSignalingAssetSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", "Supply the asset id and a nonnegative distance along the alignment.");
  const { id: raw, distanceAlongMm } = parsed.data;
  const id = asElementId(raw);
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const existing = decodeRailSignalingAsset(working[id]);
  const placement = existing?.railSignal.linearPlacement;
  if (!existing || !placement) {
    refuse("invalid_value", "Only an alignment-based signaling asset can move along the track.", [id]);
  }
  const alignment = requireAlignment(working, placement.alignmentId, distanceAlongMm);
  const { origin } = evaluateAlignmentFrame(alignment, distanceAlongMm, {
    lateralOffsetMm: placement.offsetLateralMm, verticalOffsetMm: placement.offsetVerticalMm,
  });
  // Imported signal meshes are in world coordinates. Translate all vertices
  // with the anchor and keep the original snapshot intact for undo.
  const prior = existing.railSignal;
  const delta = [origin.x - prior.xMm, origin.y - prior.yMm, origin.z - prior.zMm];
  const mesh = prior.mesh && { ...prior.mesh, positionsMm: Array.from(prior.mesh.positionsMm, (v, i) => v + geometryAt(delta, i % 3)) };
  const next: RailSignalingAssetRecord = {
    ...existing, version: existing.version + 1,
    railSignal: {
      ...prior, ...(mesh ? { mesh } : {}), linearPlacement: { ...placement, distanceAlongMm },
      xMm: origin.x, yMm: origin.y, zMm: origin.z,
    },
  };
  working[id] = storedRailElement(next);
  return finish(reader, working, [id], [{ elementId: id, field: "railSignal.distanceAlongMm", value: distanceAlongMm }], () => [], {
    summary: [`Moved ${existing.railSignal.mark} to ${lengthText(distanceAlongMm, unitSystemOf(model))} along its alignment.`],
  });
}

function execCreateClearanceEnvelope(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = createClearanceEnvelopeSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RAIL_COMMAND.createClearanceEnvelope}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  if (d.endDistanceMm <= d.startDistanceMm) refuse("invalid_value", "endDistanceMm must exceed startDistanceMm.");

  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const alignment = requireAlignment(working, d.alignmentId, d.endDistanceMm);

  const specBase = {
    name: d.name,
    alignmentId: d.alignmentId,
    startDistanceMm: d.startDistanceMm,
    endDistanceMm: d.endDistanceMm,
    gaugeStandard: d.gaugeStandard,
    halfWidthMm: d.halfWidthMm,
    heightMm: d.heightMm,
    bogieCentersMm: d.bogieCentersMm,
    lateralMarginMm: d.lateralMarginMm,
    verticalMarginMm: d.verticalMarginMm,
    stepMm: d.stepMm,
  };

  const swept = buildClearanceMesh(specBase, alignment);
  if (!swept) refuse("invalid_value", "The clearance envelope cannot be swept along this alignment.");

  const rec: RailClearanceEnvelopeRecord = {
    id,
    kind: RAIL_KIND.clearanceEnvelope,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: RAIL_CLASS.clearanceEnvelope,
    values: {
      ...(d.meta?.assetId ? { [RAIL_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [RAIL_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    railEnvelope: {
      ...specBase,
      mesh: { positionsMm: swept.positionsMm, indices: swept.indices },
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = storedRailElement(rec);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Created ${d.gaugeStandard} kinematic clearance envelope "${d.name}" from s=${(d.startDistanceMm / 1000).toFixed(1)} m to ${(d.endDistanceMm / 1000).toFixed(1)} m.`],
  });
}

export const RAIL_COMMANDS: readonly PackCommandDef[] = [
  { type: RAIL_COMMAND.createTrackCorridor, schema: createTrackCorridorSchema, execute: (m, c) => guard(() => execCreateTrackCorridor(m, c)) },
  { type: RAIL_COMMAND.placeTurnout, schema: placeTurnoutSchema, execute: (m, c) => guard(() => execPlaceTurnout(m, c)) },
  { type: RAIL_COMMAND.placeOleStructure, schema: placeOleStructureSchema, execute: (m, c) => guard(() => execPlaceOleStructure(m, c)) },
  { type: RAIL_COMMAND.createOleWireSpan, schema: createOleWireSpanSchema, execute: (m, c) => guard(() => execCreateOleWireSpan(m, c)) },
  { type: RAIL_COMMAND.placeSignalingAsset, schema: placeSignalingAssetSchema, execute: (m, c) => guard(() => execPlaceSignalingAsset(m, c)) },
  { type: RAIL_COMMAND.moveSignalingAsset, schema: moveSignalingAssetSchema, execute: (m, c) => guard(() => execMoveSignalingAsset(m, c)) },
  { type: RAIL_COMMAND.createClearanceEnvelope, schema: createClearanceEnvelopeSchema, execute: (m, c) => guard(() => execCreateClearanceEnvelope(m, c)) },
];
