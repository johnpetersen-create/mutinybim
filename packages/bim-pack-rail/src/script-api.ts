import { RAIL_COMMAND } from "./ids";
import type { RailAssetMetadata, RailProfileCode, SignalingAssetCategory, TrackFormKind } from "./elements";

/**
 * Pure, deterministic `rail.*` script-kit command builders for authoring and
 * updating IFC 4.3 railway corridors, OLE electrification, signaling, and
 * kinematic structure-gauge clearance envelopes from MutinyBIM scripts.
 */

export const railKit = {
  createTrackCorridor(input: {
    readonly id: string;
    readonly levelId: string;
    readonly name: string;
    readonly alignmentId: string;
    readonly startDistanceMm: number;
    readonly endDistanceMm: number;
    readonly gaugeMm?: number;
    readonly railProfile?: RailProfileCode;
    readonly trackForm?: TrackFormKind;
    readonly designSpeedKmh?: number;
    readonly maxCantDeficiencyMm?: number;
    readonly sleeperSpacingMm?: number;
    readonly ballastDepthMm?: number;
    readonly ballastTopWidthMm?: number;
    readonly ballastSlopeRatio?: number;
    readonly stepMm?: number;
    readonly meta?: RailAssetMetadata;
  }) {
    return { ...input, type: RAIL_COMMAND.createTrackCorridor } as const;
  },

  placeTurnout(input: {
    readonly id: string;
    readonly levelId: string;
    readonly mark: string;
    readonly turnoutType?: "simple" | "crossover" | "diamond" | "slip";
    readonly hand?: "left" | "right" | "symmetrical";
    readonly frogRatio?: string;
    readonly divergingRadiusMm: number;
    readonly lengthMm?: number;
    readonly switchBladeLengthMm?: number;
    readonly maxDivergingSpeedKmh?: number;
    readonly alignmentId: string;
    readonly distanceAlongMm: number;
    readonly branchAlignmentId?: string;
    readonly meta?: RailAssetMetadata;
  }) {
    return { ...input, type: RAIL_COMMAND.placeTurnout } as const;
  },

  placeOleStructure(input: {
    readonly id: string;
    readonly levelId: string;
    readonly mark: string;
    readonly structureType?: "single_mast" | "twin_cantilever" | "portal" | "headspan" | "bridge_mount";
    readonly voltageKv?: number;
    readonly mastHeightMm?: number;
    readonly cantileverArmMm?: number;
    readonly foundationType?: "piled" | "pad" | "bridge_anchor";
    readonly alignmentId: string;
    readonly distanceAlongMm: number;
    readonly offsetLateralMm?: number;
    readonly offsetVerticalMm?: number;
    readonly mastWidthMm?: number;
    readonly meta?: RailAssetMetadata;
  }) {
    return { ...input, type: RAIL_COMMAND.placeOleStructure } as const;
  },

  createOleWireSpan(input: {
    readonly id: string;
    readonly levelId: string;
    readonly name: string;
    readonly alignmentId: string;
    readonly startDistanceMm: number;
    readonly endDistanceMm: number;
    readonly contactHeightMm?: number;
    readonly systemHeightMm?: number;
    readonly staggerMm?: number;
    readonly maxStaggerMm?: number;
    readonly minContactHeightMm?: number;
    readonly maxContactHeightMm?: number;
    readonly mastSpacingMm?: number;
    readonly dropperSpacingMm?: number;
    readonly catenarySagMm?: number;
    readonly contactWireDiameterMm?: number;
    readonly catenaryWireDiameterMm?: number;
    readonly meta?: RailAssetMetadata;
  }) {
    return { ...input, type: RAIL_COMMAND.createOleWireSpan } as const;
  },

  placeSignalingAsset(input: {
    readonly id: string;
    readonly levelId: string;
    readonly mark: string;
    readonly category: SignalingAssetCategory;
    readonly aspectOrModel?: string;
    readonly alignmentId: string;
    readonly distanceAlongMm: number;
    readonly offsetLateralMm?: number;
    readonly offsetVerticalMm?: number;
    readonly widthMm?: number;
    readonly depthMm?: number;
    readonly heightMm?: number;
    readonly meta?: RailAssetMetadata;
  }) {
    return { ...input, type: RAIL_COMMAND.placeSignalingAsset } as const;
  },

  moveSignalingAsset(input: { readonly id: string; readonly distanceAlongMm: number }) {
    return { ...input, type: RAIL_COMMAND.moveSignalingAsset } as const;
  },

  createClearanceEnvelope(input: {
    readonly id: string;
    readonly levelId: string;
    readonly name: string;
    readonly alignmentId: string;
    readonly startDistanceMm: number;
    readonly endDistanceMm: number;
    readonly gaugeStandard?: "UIC_GC" | "UK_W12" | "UK_W10" | "HS_GAUGE" | "CUSTOM";
    readonly halfWidthMm?: number;
    readonly heightMm?: number;
    readonly bogieCentersMm?: number;
    readonly lateralMarginMm?: number;
    readonly verticalMarginMm?: number;
    readonly stepMm?: number;
    readonly meta?: RailAssetMetadata;
  }) {
    return { ...input, type: RAIL_COMMAND.createClearanceEnvelope } as const;
  },
};

// Register the public script inputs with the command union. The pack schemas
// validate these commands at execution time.
type RailCommand = ReturnType<(typeof railKit)[keyof typeof railKit]>;
type RailCommandByType = { [C in RailCommand as C["type"]]: C };
declare module "@permitzip/bim-kernel/commands" {
  interface PackCommandTypes extends RailCommandByType {}
}
