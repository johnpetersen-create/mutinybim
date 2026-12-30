// SPDX-License-Identifier: Apache-2.0
import type { Command, ParamValue, PipeMaterial, Vec2 } from "@permitzip/bim-kernel";
import {
  FIRE_SPRINKLER_CLASS,
  FIRE_SPRINKLER_DEFAULT_BASIS,
  FIRE_SPRINKLER_PARAM,
  type CeilingConstruction,
  type FireSprinklerServiceId,
  type HazardClass,
  type SprinklerCoverageType,
  type SprinklerHeadType,
  type SprinklerPipeRole,
  type SprinklerResponseType,
} from "./ids";
import { sprinklerHeadPartType } from "./heads";

export interface PlaceSprinklerHeadCommandInput {
  readonly partId: string;
  readonly typeId: string;
  readonly levelId: string;
  readonly mark: string;
  readonly position: Vec2;
  readonly offsetMm: number;
  readonly rotationDeg?: number;
  readonly headType: SprinklerHeadType;
  readonly kFactor: number;
  readonly temperatureRatingF: number;
  readonly responseType: SprinklerResponseType;
  readonly coverageType?: SprinklerCoverageType;
  readonly systemKind?: FireSprinklerServiceId;
  readonly minPressurePsi?: number;
  readonly listedMaxAreaFt2?: number;
  readonly listedMaxSpacingFt?: number;
  readonly dryListed?: boolean;
  readonly basisNote?: string;
  readonly typeName?: string;
  readonly inletDirection?: readonly [number, number, number];
  /** Optional pipe segment/fitting port to connect the sprinkler inlet to. */
  readonly connectTo?: { readonly elementId: string; readonly port: string };
}

/** Build kernel commands to place a rated sprinkler head part (and optionally connect its inlet). */
export function sprinklerHeadCommands(input: PlaceSprinklerHeadCommandInput): readonly Command[] {
  const partType = sprinklerHeadPartType({
    typeName:
      input.typeName ??
      `${input.headType.charAt(0).toUpperCase()}${input.headType.slice(1)} K-${input.kFactor} ${input.temperatureRatingF}°F`,
    headType: input.headType,
    kFactor: input.kFactor,
    temperatureRatingF: input.temperatureRatingF,
    responseType: input.responseType,
    ...(input.coverageType ? { coverageType: input.coverageType } : {}),
    ...(input.systemKind ? { systemKind: input.systemKind } : {}),
    ...(input.minPressurePsi !== undefined ? { minPressurePsi: input.minPressurePsi } : {}),
    ...(input.listedMaxAreaFt2 !== undefined ? { listedMaxAreaFt2: input.listedMaxAreaFt2 } : {}),
    ...(input.listedMaxSpacingFt !== undefined ? { listedMaxSpacingFt: input.listedMaxSpacingFt } : {}),
    ...(input.dryListed !== undefined ? { dryListed: input.dryListed } : {}),
    ...(input.basisNote ? { basisNote: input.basisNote } : {}),
    ...(input.inletDirection ? { inletDirection: input.inletDirection } : {}),
  });

  const headPackValues: Record<string, ParamValue> = {
    [FIRE_SPRINKLER_PARAM.headType]: input.headType,
    [FIRE_SPRINKLER_PARAM.kFactor]: input.kFactor,
    [FIRE_SPRINKLER_PARAM.temperatureRatingF]: input.temperatureRatingF,
    [FIRE_SPRINKLER_PARAM.responseType]: input.responseType,
    [FIRE_SPRINKLER_PARAM.coverageType]: input.coverageType ?? "standard",
    ...(input.minPressurePsi !== undefined ? { [FIRE_SPRINKLER_PARAM.minPressurePsi]: input.minPressurePsi } : {}),
    ...(input.listedMaxAreaFt2 !== undefined ? { [FIRE_SPRINKLER_PARAM.listedMaxAreaFt2]: input.listedMaxAreaFt2 } : {}),
    ...(input.listedMaxSpacingFt !== undefined ? { [FIRE_SPRINKLER_PARAM.listedMaxSpacingFt]: input.listedMaxSpacingFt } : {}),
    ...(input.dryListed !== undefined ? { [FIRE_SPRINKLER_PARAM.dryListed]: input.dryListed } : {}),
    ...(input.basisNote ? { [FIRE_SPRINKLER_PARAM.basisNote]: input.basisNote } : {}),
  };

  const out: Command[] = [
    {
      type: "place_part",
      partId: input.partId,
      typeId: input.typeId,
      levelId: input.levelId,
      mark: input.mark,
      partType,
      position: input.position,
      offsetMm: input.offsetMm,
      ...(input.rotationDeg !== undefined ? { rotationDeg: input.rotationDeg } : {}),
      discipline: "fire_protection",
    },
    {
      type: "set_element_class",
      elementIds: [input.partId],
      classId: FIRE_SPRINKLER_CLASS.head,
    },
    {
      type: "set_element_values",
      elementIds: [input.partId],
      values: headPackValues,
    },
  ];

  if (input.connectTo) {
    out.push({
      type: "connect_runs",
      a: { elementId: input.connectTo.elementId, port: input.connectTo.port },
      b: { elementId: input.partId, port: "inlet" },
    });
  }
  return out;
}

export interface SprinklerPipeRunCommandInput {
  readonly idPrefix: string;
  readonly levelId: string;
  readonly system: {
    readonly id: string;
    readonly kind: FireSprinklerServiceId;
    readonly name: string;
  };
  readonly elevationMm: number;
  readonly nominalMm: number;
  readonly material?: PipeMaterial;
  readonly spec?: string;
  readonly points: readonly Vec2[];
  readonly pipeRole: SprinklerPipeRole;
  readonly hazenWilliamsC?: number;
}

/**
 * Route a sprinkler branch line, armover, cross main, feed main, or riser on the shared kernel pipe network
 * and tag each segment with `fire_sprinkler.pipe_role` (and optional Hazen-Williams C-factor).
 */
export function sprinklerPipeRunCommands(input: SprinklerPipeRunCommandInput): readonly Command[] {
  const segCount = Math.max(0, input.points.length - 1);
  const segIds = Array.from({ length: segCount }, (_, i) => `${input.idPrefix}-s${i + 1}`);
  const values: Record<string, ParamValue> = {
    [FIRE_SPRINKLER_PARAM.pipeRole]: input.pipeRole,
    ...(input.hazenWilliamsC !== undefined ? { [FIRE_SPRINKLER_PARAM.hazenWilliamsC]: input.hazenWilliamsC } : {}),
  };

  const out: Command[] = [
    {
      type: "route_run",
      idPrefix: input.idPrefix,
      levelId: input.levelId,
      domain: "pipe",
      system: input.system,
      elevationMm: input.elevationMm,
      size: {
        shape: "pipe",
        nominalMm: input.nominalMm,
        material: input.material ?? "black_steel",
        ...(input.spec ? { spec: input.spec } : { spec: "sch40" }),
      },
      points: [...input.points],
    },
  ];
  if (segIds.length > 0) {
    out.push({
      type: "set_element_values",
      elementIds: segIds,
      values,
    });
  }
  return out;
}

export interface SetSpaceHazardCommandInput {
  readonly elementIds: readonly string[];
  readonly hazardClass: HazardClass;
  readonly ceilingConstruction?: CeilingConstruction;
  readonly designDensityGpmFt2?: number;
  readonly remoteAreaFt2?: number;
  readonly protectionRequired?: boolean;
  readonly hazardBasis?: string;
}

/** Assign NFPA 13 occupancy hazard classification parameters to one or more rooms or spaces. */
export function setSpaceHazardCommands(input: SetSpaceHazardCommandInput): readonly Command[] {
  const values: Record<string, ParamValue> = {
    [FIRE_SPRINKLER_PARAM.hazardClass]: input.hazardClass,
    [FIRE_SPRINKLER_PARAM.ceilingConstruction]: input.ceilingConstruction ?? "unobstructed",
    [FIRE_SPRINKLER_PARAM.protectionRequired]:
      input.protectionRequired ?? (input.hazardClass !== "unprotected_exempt"),
    [FIRE_SPRINKLER_PARAM.hazardBasis]: input.hazardBasis ?? FIRE_SPRINKLER_DEFAULT_BASIS,
    ...(input.designDensityGpmFt2 !== undefined
      ? { [FIRE_SPRINKLER_PARAM.designDensityGpmFt2]: input.designDensityGpmFt2 }
      : {}),
    ...(input.remoteAreaFt2 !== undefined ? { [FIRE_SPRINKLER_PARAM.remoteAreaFt2]: input.remoteAreaFt2 } : {}),
  };

  return [
    {
      type: "set_element_values",
      elementIds: [...input.elementIds],
      values,
    },
  ];
}
