import { BRIDGE_COMMAND } from "./ids";
import type { BridgeAssetMetadata, BridgeBearingDof, BridgeBearingType } from "./elements";
import type { AlignmentProfileStation, CantAlignmentSegment, HorizontalAlignmentSegment, StationEquation, SweptDiskPath, Vec2, VerticalAlignmentSegment } from "@permitzip/bim-kernel";

/**
 * Pure, deterministic `bridge.*` script-kit command builders for authoring and
 * updating IFC 4.3 bridges and curved viaducts from MutinyBIM scripts.
 */

export const bridgeKit = {
  createAlignment(input: {
    readonly id: string;
    readonly levelId: string;
    readonly name: string;
    readonly startStationMm?: number;
    readonly railHeadDistanceMm?: number;
    readonly horizontal: readonly HorizontalAlignmentSegment[];
    readonly vertical?: readonly VerticalAlignmentSegment[];
    readonly cant?: readonly CantAlignmentSegment[];
    readonly stationEquations?: readonly StationEquation[];
    readonly meta?: BridgeAssetMetadata;
  }) {
    return { ...input, type: BRIDGE_COMMAND.createAlignment } as const;
  },

  createDeckSegment(input: {
    readonly id: string;
    readonly levelId: string;
    readonly name: string;
    readonly alignmentId: string;
    readonly profileStations: readonly AlignmentProfileStation[];
    readonly stepMm?: number;
    readonly concreteGrade?: string;
    readonly minClearanceMm?: number;
    readonly groundReferenceElevationMm?: number;
    readonly meta?: BridgeAssetMetadata;
  }) {
    return { ...input, type: BRIDGE_COMMAND.createDeckSegment } as const;
  },

  createCompositeGirder(input: {
    readonly id: string;
    readonly levelId: string;
    readonly name: string;
    readonly alignmentId: string;
    readonly startDistanceMm: number;
    readonly endDistanceMm: number;
    readonly deckWidthMm: number;
    readonly topSlabThicknessMm: number;
    readonly girderCount?: number;
    readonly webDepthMm: number;
    readonly flangeWidthMm?: number;
    readonly doubleCompositeBottomSlabMm?: number;
    readonly steelGrade?: string;
    readonly concreteGrade?: string;
    readonly shearStudCount?: number;
    readonly stiffenerSpacingMm?: number;
    readonly designSoffitElevationMm?: number;
    readonly maxSoffitDeviationMm?: number;
    readonly meta?: BridgeAssetMetadata;
  }) {
    return { ...input, type: BRIDGE_COMMAND.createCompositeGirder } as const;
  },

  placeSubstructure(input: {
    readonly id: string;
    readonly levelId: string;
    readonly name: string;
    readonly role: "pier" | "pier_cap" | "abutment" | "wingwall" | "pile_cap" | "bearing_plinth" | "diaphragm" | "other";
    readonly baseOutlineMm: readonly Vec2[];
    readonly topOutlineMm?: readonly Vec2[];
    readonly baseZMm: number;
    readonly topZMm: number;
    readonly concreteGrade?: string;
    readonly meta?: BridgeAssetMetadata;
  }) {
    return { ...input, type: BRIDGE_COMMAND.placeSubstructure } as const;
  },

  placePile(input: {
    readonly id: string;
    readonly levelId: string;
    readonly mark: string;
    readonly pileType?: "bored" | "driven" | "cfa" | "caisson" | "micropile";
    readonly xMm: number;
    readonly yMm: number;
    readonly cutOffElevationMm: number;
    readonly designToeElevationMm: number;
    readonly actualToeElevationMm?: number;
    readonly diameterMm: number;
    readonly toeOffsetMm?: Vec2;
    readonly asBuiltEccentricityMm?: number;
    readonly maxEccentricityMm?: number;
    readonly requiredRockSocketMm?: number;
    readonly rockheadElevationMm?: number;
    readonly concreteGrade?: string;
    readonly meta?: BridgeAssetMetadata;
  }) {
    return { ...input, type: BRIDGE_COMMAND.placePile } as const;
  },

  updatePileAsBuilt(input: {
    readonly id: string;
    readonly actualToeElevationMm?: number;
    readonly cutOffElevationMm?: number;
    readonly asBuiltEccentricityMm?: number;
  }) {
    return { ...input, type: BRIDGE_COMMAND.updatePileAsBuilt } as const;
  },

  placeBearing(input: {
    readonly id: string;
    readonly levelId: string;
    readonly mark: string;
    readonly bearingType: BridgeBearingType;
    readonly dof: BridgeBearingDof;
    readonly xMm: number;
    readonly yMm: number;
    readonly seatingElevationMm: number;
    readonly heightMm: number;
    readonly widthMm: number;
    readonly lengthMm: number;
    readonly designLoadKn?: number;
    readonly presetOffsetMm?: number;
    readonly maxMovementMm?: number;
    readonly pierId?: string;
    readonly meta?: BridgeAssetMetadata;
  }) {
    return { ...input, type: BRIDGE_COMMAND.placeBearing } as const;
  },

  updateBearing(input: {
    readonly id: string;
    readonly seatingElevationMm?: number;
    readonly presetOffsetMm?: number;
    readonly dof?: BridgeBearingDof;
  }) {
    return { ...input, type: BRIDGE_COMMAND.updateBearing } as const;
  },

  placeTendon(input: {
    readonly id: string;
    readonly levelId: string;
    readonly mark: string;
    readonly paths: readonly SweptDiskPath[];
    readonly nominalDiameterMm: number;
    readonly ductDiameterMm?: number;
    readonly strandCount?: number;
    readonly steelGrade?: string;
    readonly jackingForceKn?: number;
    readonly minBendRadiusMm?: number;
    readonly hostId?: string;
    readonly meta?: BridgeAssetMetadata;
  }) {
    return { ...input, type: BRIDGE_COMMAND.placeTendon } as const;
  },
};

// Register the public script inputs with the command union. The pack schemas
// validate these commands at execution time.
type BridgeCommand = ReturnType<(typeof bridgeKit)[keyof typeof bridgeKit]>;
type BridgeCommandByType = { [C in BridgeCommand as C["type"]]: C };
declare module "@permitzip/bim-kernel/commands" {
  interface PackCommandTypes extends BridgeCommandByType {}
}
