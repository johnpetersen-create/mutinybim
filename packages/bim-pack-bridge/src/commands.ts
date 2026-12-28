import { z } from "zod";
import { geometryAt, asElementId, canonicalJson, draftElements, finish, guard, lengthText, refuse, TrackedReader, unitSystemOf, type BimElement, type ExecuteResult, type ModelState, type PackCommand } from "@permitzip/bim-kernel";
import { alignment3dLengthMm, sweepSectionAlongAlignment, sweptDiskPathLengthMm, type Alignment3dSpec, type PackCommandDef } from "@permitzip/bim-pack/runtime";
import {
  storedBridgeElement,
  bearingValues,
  computePileVolumeM3,
  computeTendonSteelMassKg,
  decodeBridgeAlignment,
  decodeBridgeBearing,
  decodeBridgePile,
  pileElevationIssue,
  pileValues,
  substructureLoft,
  type BridgeAlignmentRecord,
  type BridgeBearingRecord,
  type BridgeDeckSegmentRecord,
  type BridgePileRecord,
  type BridgeSubstructureRecord,
  type BridgeTendonRecord,
} from "./elements";
import { BRIDGE_CLASS, BRIDGE_COMMAND, BRIDGE_KIND, BRIDGE_PARAM } from "./ids";

const vec2Schema = z.object({ x: z.number().finite(), y: z.number().finite() }).strict();
const vec3Schema = z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }).strict();

const metaSchema = z
  .object({
    assetId: z.string().trim().min(1).max(120).optional(),
    uniclassCode: z.string().trim().min(1).max(40).optional(),
    bridgePart: z.string().trim().min(1).max(40).optional(),
    materialGrade: z.string().trim().min(1).max(40).optional(),
    designLifeYears: z.number().int().min(1).max(200).optional(),
    requireAssetData: z.boolean().optional(),
  })
  .strict()
  .optional();

const createAlignmentSchema = z
  .object({
    type: z.literal(BRIDGE_COMMAND.createAlignment),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    name: z.string().trim().min(1).max(160),
    startStationMm: z.number().finite().default(0),
    railHeadDistanceMm: z.number().finite().positive().default(1500),
    horizontal: z
      .array(
        z
          .object({
            kind: z.enum(["line", "circular_arc", "clothoid", "cubic_spiral", "bloss_curve", "cosine_spiral", "sine_spiral"]),
            startPoint: vec2Schema,
            startDirectionRad: z.number().finite(),
            lengthMm: z.number().finite().positive(),
            startRadiusMm: z.number().optional(),
            endRadiusMm: z.number().optional(),
          })
          .strict(),
      )
      .min(1),
    vertical: z
      .array(
        z
          .object({
            kind: z.enum(["constant_gradient", "parabolic_arc", "circular_arc"]),
            startDistMm: z.number().finite(),
            horizontalLengthMm: z.number().finite().positive(),
            startHeightMm: z.number().finite(),
            startGradient: z.number().finite(),
            endGradient: z.number().finite().optional(),
          })
          .strict(),
      )
      .optional(),
    cant: z
      .array(
        z
          .object({
            kind: z.enum(["constant_cant", "linear_transition", "bloss_curve", "cosine_curve", "sine_curve"]),
            startDistMm: z.number().finite(),
            horizontalLengthMm: z.number().finite().positive(),
            startCantLeftMm: z.number().finite(),
            endCantLeftMm: z.number().finite().optional(),
            startCantRightMm: z.number().finite(),
            endCantRightMm: z.number().finite().optional(),
          })
          .strict(),
      )
      .optional(),
    stationEquations: z
      .array(z.object({ distanceAlongMm: z.number().finite(), outgoingStationMm: z.number().finite() }).strict())
      .optional(),
    meta: metaSchema,
  })
  .strict();

const createDeckSegmentSchema = z
  .object({
    type: z.literal(BRIDGE_COMMAND.createDeckSegment),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    name: z.string().trim().min(1).max(160),
    alignmentId: z.string().trim().min(1),
    profileStations: z
      .array(
        z
          .object({
            distanceAlongMm: z.number().finite(),
            outer: z.array(vec2Schema).min(3),
            holes: z.array(z.array(vec2Schema).min(3)).optional(),
            lateralOffsetMm: z.number().finite().optional(),
            verticalOffsetMm: z.number().finite().optional(),
          })
          .strict(),
      )
      .min(2),
    stepMm: z.number().finite().min(250).max(20_000).default(2500),
    concreteGrade: z.string().trim().min(1).max(40).default("C50/60"),
    minClearanceMm: z.number().finite().positive().optional(),
    groundReferenceElevationMm: z.number().finite().optional(),
    meta: metaSchema,
  })
  .strict();

const createCompositeGirderSchema = z
  .object({
    type: z.literal(BRIDGE_COMMAND.createCompositeGirder),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    name: z.string().trim().min(1).max(160),
    alignmentId: z.string().trim().min(1),
    startDistanceMm: z.number().finite(),
    endDistanceMm: z.number().finite(),
    deckWidthMm: z.number().finite().positive(),
    topSlabThicknessMm: z.number().finite().positive(),
    girderCount: z.number().int().min(1).max(12).default(2),
    webDepthMm: z.number().finite().positive(),
    flangeWidthMm: z.number().finite().positive().default(800),
    doubleCompositeBottomSlabMm: z.number().finite().positive().optional(),
    steelGrade: z.string().trim().min(1).max(40).default("S355J2W"),
    concreteGrade: z.string().trim().min(1).max(40).default("C50/60"),
    shearStudCount: z.number().int().min(0).optional(),
    stiffenerSpacingMm: z.number().finite().positive().optional(),
    designSoffitElevationMm: z.number().finite().optional(),
    maxSoffitDeviationMm: z.number().finite().positive().optional(),
    meta: metaSchema,
  })
  .strict();

const placeSubstructureSchema = z
  .object({
    type: z.literal(BRIDGE_COMMAND.placeSubstructure),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    name: z.string().trim().min(1).max(160),
    role: z.enum(["pier", "pier_cap", "abutment", "wingwall", "pile_cap", "bearing_plinth", "diaphragm", "other"]),
    baseOutlineMm: z.array(vec2Schema).min(3),
    topOutlineMm: z.array(vec2Schema).min(3).optional(),
    baseZMm: z.number().finite(),
    topZMm: z.number().finite(),
    concreteGrade: z.string().trim().min(1).max(40).default("C40/50"),
    meta: metaSchema,
  })
  .strict();

const placePileSchema = z
  .object({
    type: z.literal(BRIDGE_COMMAND.placePile),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    mark: z.string().trim().min(1).max(60),
    pileType: z.enum(["bored", "driven", "cfa", "caisson", "micropile"]).default("bored"),
    xMm: z.number().finite(),
    yMm: z.number().finite(),
    cutOffElevationMm: z.number().finite(),
    designToeElevationMm: z.number().finite(),
    actualToeElevationMm: z.number().finite().optional(),
    diameterMm: z.number().finite().min(150).max(5000),
    toeOffsetMm: vec2Schema.optional(),
    asBuiltEccentricityMm: z.number().finite().min(0).optional(),
    maxEccentricityMm: z.number().finite().positive().optional(),
    requiredRockSocketMm: z.number().finite().min(0).optional(),
    rockheadElevationMm: z.number().finite().optional(),
    concreteGrade: z.string().trim().min(1).max(40).default("C40/50"),
    meta: metaSchema,
  })
  .strict();

const updatePileAsBuiltSchema = z
  .object({
    type: z.literal(BRIDGE_COMMAND.updatePileAsBuilt),
    id: z.string().trim().min(1).max(120),
    actualToeElevationMm: z.number().finite().optional(),
    cutOffElevationMm: z.number().finite().optional(),
    asBuiltEccentricityMm: z.number().finite().min(0).optional(),
  })
  .strict();

const placeBearingSchema = z
  .object({
    type: z.literal(BRIDGE_COMMAND.placeBearing),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    mark: z.string().trim().min(1).max(60),
    bearingType: z.enum(["pot", "elastomeric", "spherical", "rocker", "roller", "guide", "cylindrical", "disk"]),
    dof: z.enum(["fixed", "longitudinal_guided", "transverse_guided", "free"]),
    xMm: z.number().finite(),
    yMm: z.number().finite(),
    seatingElevationMm: z.number().finite(),
    heightMm: z.number().finite().positive(),
    widthMm: z.number().finite().positive(),
    lengthMm: z.number().finite().positive(),
    designLoadKn: z.number().finite().positive().optional(),
    presetOffsetMm: z.number().finite().optional(),
    maxMovementMm: z.number().finite().positive().optional(),
    pierId: z.string().trim().min(1).optional(),
    meta: metaSchema,
  })
  .strict();

const updateBearingSchema = z
  .object({
    type: z.literal(BRIDGE_COMMAND.updateBearing),
    id: z.string().trim().min(1).max(120),
    seatingElevationMm: z.number().finite().optional(),
    presetOffsetMm: z.number().finite().optional(),
    dof: z.enum(["fixed", "longitudinal_guided", "transverse_guided", "free"]).optional(),
  })
  .strict();

const placeTendonSchema = z
  .object({
    type: z.literal(BRIDGE_COMMAND.placeTendon),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1),
    mark: z.string().trim().min(1).max(60),
    paths: z
      .array(
        z
          .object({
            pointsMm: z.array(vec3Schema).min(2),
            radiusMm: z.number().finite().positive(),
            filletRadiusMm: z.number().finite().positive().optional(),
          })
          .strict(),
      )
      .min(1),
    nominalDiameterMm: z.number().finite().positive(),
    ductDiameterMm: z.number().finite().positive().optional(),
    strandCount: z.number().int().min(1).max(100).default(1),
    steelGrade: z.string().trim().min(1).max(40).default("Y1860S7"),
    jackingForceKn: z.number().finite().positive().optional(),
    minBendRadiusMm: z.number().finite().positive().optional(),
    hostId: z.string().trim().min(1).optional(),
    meta: metaSchema,
  })
  .strict();

function requireLevel(working: Record<string, BimElement>, levelId: string): void {
  const lv = working[levelId];
  if (!lv || lv.kind !== "level") refuse("invalid_value", `Level "${levelId}" was not found.`);
}

function freshId(working: Readonly<Record<string, BimElement>>, raw: string) {
  const id = asElementId(raw);
  if (working[id]) refuse("invalid_value", "Element id " + raw + " is already in use.", [id]);
  return id;
}

function execCreateAlignment(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = createAlignmentSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${BRIDGE_COMMAND.createAlignment}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const spec: Alignment3dSpec = {
    id: d.id,
    name: d.name,
    startStationMm: d.startStationMm,
    railHeadDistanceMm: d.railHeadDistanceMm,
    horizontal: d.horizontal,
    ...(d.vertical ? { vertical: d.vertical } : {}),
    ...(d.cant ? { cant: d.cant } : {}),
    ...(d.stationEquations ? { stationEquations: d.stationEquations } : {}),
  };
  const lenM = Math.round((alignment3dLengthMm(spec) / 1000) * 100) / 100;
  const rec: BridgeAlignmentRecord = {
    id,
    kind: BRIDGE_KIND.alignment,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: BRIDGE_CLASS.alignment,
    values: {
      ...(d.meta?.assetId ? { [BRIDGE_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [BRIDGE_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    alignmentSpec: spec,
    ...(d.meta ? { meta: d.meta } : {}),
  };
  working[id] = storedBridgeElement(rec);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Created 3D bridge alignment "${d.name}" (${lenM} m).`],
  });
}

function execCreateDeckSegment(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = createDeckSegmentSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${BRIDGE_COMMAND.createDeckSegment}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const alignRec = decodeBridgeAlignment(working[d.alignmentId]);
  if (!alignRec) refuse("invalid_value", `Bridge alignment "${d.alignmentId}" was not found.`);

  const swept = sweepSectionAlongAlignment(alignRec.alignmentSpec, d.profileStations, { stepMm: d.stepMm });
  if (!swept) refuse("invalid_value", `Could not sweep deck section "${d.name}" along alignment "${d.alignmentId}".`);

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < swept.positionsMm.length; i += 3) {
    const x = geometryAt(swept.positionsMm, i);
    const y = geometryAt(swept.positionsMm, i + 1);
    const z = geometryAt(swept.positionsMm, i + 2);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  const volRounded = Math.round(swept.volumeM3 * 1000) / 1000;
  const rec: BridgeDeckSegmentRecord = {
    id,
    kind: BRIDGE_KIND.deckSegment,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: BRIDGE_CLASS.deckSegment,
    values: {
      [BRIDGE_PARAM.concreteGrade]: d.concreteGrade,
      [BRIDGE_PARAM.volumeM3]: volRounded,
      [BRIDGE_PARAM.soffitElevationMm]: Math.round(minZ),
      ...(d.minClearanceMm !== undefined ? { [BRIDGE_PARAM.minClearanceMm]: d.minClearanceMm } : {}),
      ...(d.meta?.assetId ? { [BRIDGE_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [BRIDGE_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    bridgeDeck: {
      name: d.name,
      alignmentId: d.alignmentId,
      // Store the same station order the sweep uses, including on IFC export.
      profileStations: [...d.profileStations].sort((a, b) => a.distanceAlongMm - b.distanceAlongMm),
      stepMm: d.stepMm,
      concreteGrade: d.concreteGrade,
      soffitElevationMm: minZ,
      ...(d.minClearanceMm !== undefined ? { minClearanceMm: d.minClearanceMm } : {}),
      ...(d.groundReferenceElevationMm !== undefined ? { groundReferenceElevationMm: d.groundReferenceElevationMm } : {}),
      mesh: { positionsMm: swept.positionsMm, indices: swept.indices },
      boundsMm: { minX, minY, minZ, maxX, maxY, maxZ },
      volumeM3: volRounded,
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = storedBridgeElement(rec);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Created bridge deck segment "${d.name}" (${volRounded} m³).`],
  });
}

function execCreateCompositeGirder(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = createCompositeGirderSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${BRIDGE_COMMAND.createCompositeGirder}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  if (d.endDistanceMm <= d.startDistanceMm) refuse("invalid_value", "endDistanceMm must be greater than startDistanceMm.");
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const alignRec = decodeBridgeAlignment(working[d.alignmentId]);
  if (!alignRec) refuse("invalid_value", `Bridge alignment "${d.alignmentId}" was not found.`);

  const totalDepth = d.topSlabThicknessMm + d.webDepthMm + (d.doubleCompositeBottomSlabMm ?? 0);
  const hw = d.deckWidthMm / 2;
  const outer = [
    { x: -hw, y: -totalDepth },
    { x: hw, y: -totalDepth },
    { x: hw, y: 0 },
    { x: -hw, y: 0 },
  ];
  const innerHw = Math.max(200, hw - 600);
  const hole =
    d.doubleCompositeBottomSlabMm !== undefined
      ? [
          { x: -innerHw, y: -(totalDepth - d.doubleCompositeBottomSlabMm) },
          { x: innerHw, y: -(totalDepth - d.doubleCompositeBottomSlabMm) },
          { x: innerHw, y: -d.topSlabThicknessMm },
          { x: -innerHw, y: -d.topSlabThicknessMm },
        ]
      : undefined;

  const stations = [
    { distanceAlongMm: d.startDistanceMm, outer, ...(hole ? { holes: [hole] } : {}) },
    { distanceAlongMm: d.endDistanceMm, outer, ...(hole ? { holes: [hole] } : {}) },
  ];
  const swept = sweepSectionAlongAlignment(alignRec.alignmentSpec, stations, { stepMm: 4000 });
  if (!swept) refuse("invalid_value", `Could not sweep composite girder "${d.name}".`);

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < swept.positionsMm.length; i += 3) {
    const x = geometryAt(swept.positionsMm, i);
    const y = geometryAt(swept.positionsMm, i + 1);
    const z = geometryAt(swept.positionsMm, i + 2);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  const spanM = (d.endDistanceMm - d.startDistanceMm) / 1000;
  // Nominal concrete volume (top slab + optional bottom slab over piers) and weathering steel mass estimate.
  const slabThicknessM = (d.topSlabThicknessMm + (d.doubleCompositeBottomSlabMm ?? 0)) / 1000;
  const concreteVolM3 = Math.round(spanM * (d.deckWidthMm / 1000) * slabThicknessM * 1000) / 1000;
  const steelAreaMm2 = d.girderCount * (d.webDepthMm * 24 + 2 * d.flangeWidthMm * 40);
  const steelMassKg = Math.round(spanM * 1000 * steelAreaMm2 * 7.85e-6);

  const rec: BridgeDeckSegmentRecord = {
    id,
    kind: BRIDGE_KIND.deckSegment,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: BRIDGE_CLASS.deckSegment,
    values: {
      [BRIDGE_PARAM.concreteGrade]: d.concreteGrade,
      [BRIDGE_PARAM.volumeM3]: concreteVolM3,
      [BRIDGE_PARAM.soffitElevationMm]: Math.round(minZ),
      ...(d.meta?.assetId ? { [BRIDGE_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [BRIDGE_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    bridgeDeck: {
      name: d.name,
      alignmentId: d.alignmentId,
      profileStations: stations,
      concreteGrade: d.concreteGrade,
      soffitElevationMm: minZ,
      ...(d.designSoffitElevationMm !== undefined ? { designSoffitElevationMm: d.designSoffitElevationMm } : {}),
      ...(d.maxSoffitDeviationMm !== undefined ? { maxSoffitDeviationMm: d.maxSoffitDeviationMm } : {}),
      compositeSteel: {
        steelGrade: d.steelGrade,
        girderCount: d.girderCount,
        webDepthMm: d.webDepthMm,
        flangeWidthMm: d.flangeWidthMm,
        ...(d.doubleCompositeBottomSlabMm !== undefined ? { doubleCompositeBottomSlabMm: d.doubleCompositeBottomSlabMm } : {}),
        ...(d.shearStudCount !== undefined ? { shearStudCount: d.shearStudCount } : {}),
        ...(d.stiffenerSpacingMm !== undefined ? { stiffenerSpacingMm: d.stiffenerSpacingMm } : {}),
        steelMassKg,
      },
      mesh: { positionsMm: swept.positionsMm, indices: swept.indices },
      boundsMm: { minX, minY, minZ, maxX, maxY, maxZ },
      volumeM3: concreteVolM3,
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = storedBridgeElement(rec);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Created ${d.doubleCompositeBottomSlabMm ? "double-composite" : "composite"} steel-concrete girder "${d.name}" (${concreteVolM3} m³ concrete, ${steelMassKg} kg ${d.steelGrade}).`],
  });
}

function execPlaceSubstructure(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = placeSubstructureSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${BRIDGE_COMMAND.placeSubstructure}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  if (d.topZMm <= d.baseZMm) refuse("invalid_value", "Substructure topZMm must be greater than baseZMm.");
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const loft = substructureLoft(d);
  if (!loft || !(loft.volumeM3 > 0)) refuse("invalid_value", "The substructure sections must form a closed solid with positive volume.");
  const volumeM3 = Math.round(loft.volumeM3 * 1000) / 1000;
  const rec: BridgeSubstructureRecord = {
    id,
    kind: BRIDGE_KIND.substructure,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: BRIDGE_CLASS.substructure,
    values: {
      [BRIDGE_PARAM.concreteGrade]: d.concreteGrade,
      [BRIDGE_PARAM.volumeM3]: volumeM3,
      ...(d.meta?.assetId ? { [BRIDGE_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [BRIDGE_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    bridgeSubstructure: {
      name: d.name,
      role: d.role,
      baseOutlineMm: d.baseOutlineMm,
      ...(d.topOutlineMm ? { topOutlineMm: d.topOutlineMm } : {}),
      baseZMm: d.baseZMm,
      topZMm: d.topZMm,
      concreteGrade: d.concreteGrade,
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = storedBridgeElement(rec);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Placed bridge ${d.role} "${d.name}" (${volumeM3} m³).`],
  });
}

function execPlacePile(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = placePileSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${BRIDGE_COMMAND.placePile}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  const issue = pileElevationIssue(d);
  if (issue) refuse("invalid_value", issue);
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const spec = {
    mark: d.mark,
    pileType: d.pileType,
    xMm: d.xMm,
    yMm: d.yMm,
    cutOffElevationMm: d.cutOffElevationMm,
    designToeElevationMm: d.designToeElevationMm,
    ...(d.actualToeElevationMm !== undefined ? { actualToeElevationMm: d.actualToeElevationMm } : {}),
    diameterMm: d.diameterMm,
    ...(d.toeOffsetMm ? { toeOffsetMm: d.toeOffsetMm } : {}),
    ...(d.asBuiltEccentricityMm !== undefined ? { asBuiltEccentricityMm: d.asBuiltEccentricityMm } : {}),
    ...(d.maxEccentricityMm !== undefined ? { maxEccentricityMm: d.maxEccentricityMm } : {}),
    ...(d.requiredRockSocketMm !== undefined ? { requiredRockSocketMm: d.requiredRockSocketMm } : {}),
    ...(d.rockheadElevationMm !== undefined ? { rockheadElevationMm: d.rockheadElevationMm } : {}),
    concreteGrade: d.concreteGrade,
    ...(d.meta ? { meta: d.meta } : {}),
  };
  const vol = computePileVolumeM3(spec);
  const rec: BridgePileRecord = {
    id,
    kind: BRIDGE_KIND.pile,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: BRIDGE_CLASS.pile,
    values: {
      ...pileValues(spec),
      ...(d.meta?.assetId ? { [BRIDGE_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [BRIDGE_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    bridgePile: spec,
  };
  working[id] = storedBridgeElement(rec);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Placed ${d.pileType} pile ${d.mark} (Ø${lengthText(d.diameterMm, unitSystemOf(model))}, ${vol} m³).`],
  });
}

function execUpdatePileAsBuilt(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = updatePileAsBuiltSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${BRIDGE_COMMAND.updatePileAsBuilt}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = asElementId(d.id);
  const existing = decodeBridgePile(working[id]);
  if (!existing) refuse("invalid_value", `Bridge pile "${d.id}" was not found.`, [id]);
  const nextSpec = {
    ...existing.bridgePile,
    ...(d.actualToeElevationMm !== undefined ? { actualToeElevationMm: d.actualToeElevationMm } : {}),
    ...(d.cutOffElevationMm !== undefined ? { cutOffElevationMm: d.cutOffElevationMm } : {}),
    ...(d.asBuiltEccentricityMm !== undefined ? { asBuiltEccentricityMm: d.asBuiltEccentricityMm } : {}),
  };
  const issue = pileElevationIssue(nextSpec);
  if (issue) refuse("invalid_value", issue, [id]);
  const nextRec: BridgePileRecord = {
    ...existing,
    version: existing.version + 1,
    values: {
      ...existing.values,
      ...pileValues(nextSpec),
    },
    bridgePile: nextSpec,
  };
  working[id] = storedBridgeElement(nextRec);
  const writes = Object.entries(d).filter(([key]) => key !== "type" && key !== "id")
    .map(([field, value]) => ({ elementId: id, field, value: canonicalJson(value) }));
  return finish(reader, working, [id], writes, () => [], {
    summary: [`Updated as-built record for pile ${nextSpec.mark}.`],
  });
}

function execPlaceBearing(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = placeBearingSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${BRIDGE_COMMAND.placeBearing}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const rec: BridgeBearingRecord = {
    id,
    kind: BRIDGE_KIND.bearing,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: BRIDGE_CLASS.bearing,
    values: {
      ...bearingValues(d),
      ...(d.meta?.assetId ? { [BRIDGE_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [BRIDGE_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    bridgeBearing: {
      mark: d.mark,
      bearingType: d.bearingType,
      dof: d.dof,
      xMm: d.xMm,
      yMm: d.yMm,
      seatingElevationMm: d.seatingElevationMm,
      heightMm: d.heightMm,
      widthMm: d.widthMm,
      lengthMm: d.lengthMm,
      ...(d.designLoadKn !== undefined ? { designLoadKn: d.designLoadKn } : {}),
      ...(d.presetOffsetMm !== undefined ? { presetOffsetMm: d.presetOffsetMm } : {}),
      ...(d.maxMovementMm !== undefined ? { maxMovementMm: d.maxMovementMm } : {}),
      ...(d.pierId ? { pierId: d.pierId } : {}),
      ...(d.meta ? { meta: d.meta } : {}),
    },
  };
  working[id] = storedBridgeElement(rec);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Placed ${d.bearingType} bearing ${d.mark} (${d.dof}).`],
  });
}

function execUpdateBearing(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = updateBearingSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${BRIDGE_COMMAND.updateBearing}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = asElementId(d.id);
  const existing = decodeBridgeBearing(working[id]);
  if (!existing) refuse("invalid_value", `Bridge bearing "${d.id}" was not found.`, [id]);
  // Imported mesh vertices are in world coordinates. Move them with the seat.
  const { mesh, seatingElevationMm } = existing.bridgeBearing;
  const dz = (d.seatingElevationMm ?? seatingElevationMm) - seatingElevationMm;
  const nextSpec = {
    ...existing.bridgeBearing,
    ...(mesh && dz !== 0 ? { mesh: {
      ...mesh, positionsMm: Array.from(mesh.positionsMm, (v, i) => i % 3 === 2 ? v + dz : v),
    } } : {}),
    ...(d.seatingElevationMm !== undefined ? { seatingElevationMm: d.seatingElevationMm } : {}),
    ...(d.presetOffsetMm !== undefined ? { presetOffsetMm: d.presetOffsetMm } : {}),
    ...(d.dof !== undefined ? { dof: d.dof } : {}),
  };
  if (nextSpec.dof === undefined && nextSpec.presetOffsetMm !== undefined) {
    refuse("invalid_value", "Set the bearing movement setting before applying a preset.", [id]);
  }
  const nextRec: BridgeBearingRecord = {
    ...existing,
    version: existing.version + 1,
    values: {
      ...existing.values,
      ...bearingValues(nextSpec),
    },
    bridgeBearing: nextSpec,
  };
  working[id] = storedBridgeElement(nextRec);
  const writes = Object.entries(d).filter(([key]) => key !== "type" && key !== "id")
    .map(([field, value]) => ({ elementId: id, field, value: canonicalJson(value) }));
  return finish(reader, working, [id], writes, () => [], {
    summary: [`Updated bearing ${nextSpec.mark}.`],
  });
}

function execPlaceTendon(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = placeTendonSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${BRIDGE_COMMAND.placeTendon}: ${parsed.error.issues.map(i => i.message).join(", ")}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = freshId(working, d.id);
  requireLevel(working, d.levelId);
  const spec = {
    mark: d.mark,
    paths: d.paths,
    nominalDiameterMm: d.nominalDiameterMm,
    ...(d.ductDiameterMm !== undefined ? { ductDiameterMm: d.ductDiameterMm } : {}),
    strandCount: d.strandCount,
    steelGrade: d.steelGrade,
    ...(d.jackingForceKn !== undefined ? { jackingForceKn: d.jackingForceKn } : {}),
    ...(d.minBendRadiusMm !== undefined ? { minBendRadiusMm: d.minBendRadiusMm } : {}),
    ...(d.hostId ? { hostId: d.hostId } : {}),
    ...(d.meta ? { meta: d.meta } : {}),
  };
  if (spec.paths.some(path => !(sweptDiskPathLengthMm(path) > 0))) refuse("invalid_value", "Every tendon path needs a positive length.");
  const massKg = computeTendonSteelMassKg(spec);
  const rec: BridgeTendonRecord = {
    id,
    kind: BRIDGE_KIND.tendon,
    version: 1,
    authoredRev: {},
    levelId: d.levelId,
    classId: BRIDGE_CLASS.tendon,
    values: {
      [BRIDGE_PARAM.tendonDiameterMm]: d.nominalDiameterMm,
      [BRIDGE_PARAM.tendonMassKg]: massKg,
      ...(d.jackingForceKn !== undefined ? { [BRIDGE_PARAM.tendonJackingForceKn]: d.jackingForceKn } : {}),
      ...(d.minBendRadiusMm !== undefined ? { [BRIDGE_PARAM.tendonMinRadiusMm]: d.minBendRadiusMm } : {}),
      ...(d.meta?.assetId ? { [BRIDGE_PARAM.assetId]: d.meta.assetId } : {}),
      ...(d.meta?.uniclassCode ? { [BRIDGE_PARAM.uniclassCode]: d.meta.uniclassCode } : {}),
    },
    bridgeTendon: spec,
  };
  working[id] = storedBridgeElement(rec);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Placed prestressing tendon ${d.mark} (${massKg} kg).`],
  });
}

export const BRIDGE_COMMANDS: readonly PackCommandDef[] = [
  { type: BRIDGE_COMMAND.createAlignment, schema: createAlignmentSchema, execute: (m, c) => guard(() => execCreateAlignment(m, c)) },
  { type: BRIDGE_COMMAND.createDeckSegment, schema: createDeckSegmentSchema, execute: (m, c) => guard(() => execCreateDeckSegment(m, c)) },
  { type: BRIDGE_COMMAND.createCompositeGirder, schema: createCompositeGirderSchema, execute: (m, c) => guard(() => execCreateCompositeGirder(m, c)) },
  { type: BRIDGE_COMMAND.placeSubstructure, schema: placeSubstructureSchema, execute: (m, c) => guard(() => execPlaceSubstructure(m, c)) },
  { type: BRIDGE_COMMAND.placePile, schema: placePileSchema, execute: (m, c) => guard(() => execPlacePile(m, c)) },
  { type: BRIDGE_COMMAND.updatePileAsBuilt, schema: updatePileAsBuiltSchema, execute: (m, c) => guard(() => execUpdatePileAsBuilt(m, c)) },
  { type: BRIDGE_COMMAND.placeBearing, schema: placeBearingSchema, execute: (m, c) => guard(() => execPlaceBearing(m, c)) },
  { type: BRIDGE_COMMAND.updateBearing, schema: updateBearingSchema, execute: (m, c) => guard(() => execUpdateBearing(m, c)) },
  { type: BRIDGE_COMMAND.placeTendon, schema: placeTendonSchema, execute: (m, c) => guard(() => execPlaceTendon(m, c)) },
];
