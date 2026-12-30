import type { Command } from "@permitzip/bim-kernel";
import {
  OHDOOR_CLASS,
  OHDOOR_DEFAULT_BASIS,
  OHDOOR_PARAM,
  type OperatorPhase,
  type OperatorSide,
  type RollingOperator,
  type SectionalLiftType,
  type SectionalOperator,
  type SpringMount,
} from "./ids";

export interface SectionalDoorCommandInput {
  readonly elementId: string;
  readonly typeId: string;
  readonly typeName?: string;
  readonly createType?: boolean;
  readonly hostId: string;
  readonly mark: string;
  readonly s: number;
  readonly side?: 1 | -1;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly liftType: SectionalLiftType;
  readonly trackSizeMm?: number;
  readonly trackRadiusMm?: number;
  readonly highLiftMm?: number;
  readonly roofPitchDeg?: number;
  readonly sectionCount?: number;
  readonly springMount?: SpringMount;
  readonly operator?: SectionalOperator;
  readonly operatorSide?: OperatorSide;
  readonly operatorVoltageV?: number;
  readonly operatorPhase?: OperatorPhase;
  readonly operatorHp?: number;
  readonly operatorVa?: number;
  readonly headroomMm?: number;
  readonly backroomMm?: number;
  readonly sideroomLeftMm?: number;
  readonly sideroomRightMm?: number;
  readonly operatorServiceMm?: number;
  readonly planningBasis?: string;
}

export function ohdoorSectionalCommands(input: SectionalDoorCommandInput): readonly Command[] {
  const typeValues: Record<string, string | number | boolean> = {
    "architecture.door_operation": "ROLLINGUP",
    [OHDOOR_PARAM.liftType]: input.liftType,
    ...(input.trackSizeMm !== undefined ? { [OHDOOR_PARAM.trackSizeMm]: input.trackSizeMm } : {}),
    ...(input.trackRadiusMm !== undefined ? { [OHDOOR_PARAM.trackRadiusMm]: input.trackRadiusMm } : {}),
    ...(input.highLiftMm !== undefined ? { [OHDOOR_PARAM.highLiftMm]: input.highLiftMm } : {}),
    ...(input.roofPitchDeg !== undefined ? { [OHDOOR_PARAM.roofPitchDeg]: input.roofPitchDeg } : {}),
    ...(input.sectionCount !== undefined ? { [OHDOOR_PARAM.sectionCount]: input.sectionCount } : {}),
    ...(input.springMount !== undefined ? { [OHDOOR_PARAM.springMount]: input.springMount } : {}),
    ...(input.operator !== undefined ? { [OHDOOR_PARAM.operator]: input.operator } : {}),
    ...(input.operatorSide !== undefined ? { [OHDOOR_PARAM.operatorSide]: input.operatorSide } : {}),
    ...(input.operatorVoltageV !== undefined ? { [OHDOOR_PARAM.operatorVoltageV]: input.operatorVoltageV } : {}),
    ...(input.operatorPhase !== undefined ? { [OHDOOR_PARAM.operatorPhase]: input.operatorPhase } : {}),
    ...(input.operatorHp !== undefined ? { [OHDOOR_PARAM.operatorHp]: input.operatorHp } : {}),
    ...(input.operatorVa !== undefined ? { [OHDOOR_PARAM.operatorVa]: input.operatorVa } : {}),
    ...(input.headroomMm !== undefined ? { [OHDOOR_PARAM.headroomMm]: input.headroomMm } : {}),
    ...(input.backroomMm !== undefined ? { [OHDOOR_PARAM.backroomMm]: input.backroomMm } : {}),
    ...(input.sideroomLeftMm !== undefined ? { [OHDOOR_PARAM.sideroomLeftMm]: input.sideroomLeftMm } : {}),
    ...(input.sideroomRightMm !== undefined ? { [OHDOOR_PARAM.sideroomRightMm]: input.sideroomRightMm } : {}),
    ...(input.operatorServiceMm !== undefined ? { [OHDOOR_PARAM.operatorServiceMm]: input.operatorServiceMm } : {}),
    [OHDOOR_PARAM.planningBasis]: input.planningBasis ?? OHDOOR_DEFAULT_BASIS,
  };

  const out: Command[] = [];
  if (input.createType !== false) {
    out.push({
      type: "create_element_type",
      typeId: input.typeId,
      name: input.typeName ?? `Sectional overhead door (${input.liftType.replace(/_/g, " ")})`,
      classId: OHDOOR_CLASS.sectional,
      forKinds: ["opening"],
      size: { widthMm: input.widthMm, heightMm: input.heightMm },
      values: typeValues,
    });
  }
  out.push(
    {
      type: "create_hosted",
      elementId: input.elementId,
      kind: "opening",
      openingType: "door",
      hostId: input.hostId,
      mark: input.mark,
      s: input.s,
      side: input.side ?? 1,
      typeId: input.typeId,
      size: { widthMm: input.widthMm, heightMm: input.heightMm },
    },
    { type: "set_element_class", elementIds: [input.elementId], classId: OHDOOR_CLASS.sectional },
  );
  return out;
}

export interface RollingDoorCommandInput {
  readonly elementId: string;
  readonly typeId: string;
  readonly typeName?: string;
  readonly createType?: boolean;
  readonly hostId: string;
  readonly mark: string;
  readonly s: number;
  readonly side?: 1 | -1;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly hoodHeightMm?: number;
  readonly hoodDepthMm?: number;
  readonly guideWidthMm?: number;
  readonly guideDepthMm?: number;
  readonly slatHeightMm?: number;
  readonly operator?: RollingOperator;
  readonly operatorSide?: OperatorSide;
  readonly operatorVoltageV?: number;
  readonly operatorPhase?: OperatorPhase;
  readonly operatorHp?: number;
  readonly operatorVa?: number;
  readonly headroomMm?: number;
  readonly backroomMm?: number;
  readonly sideroomLeftMm?: number;
  readonly sideroomRightMm?: number;
  readonly operatorServiceMm?: number;
  readonly planningBasis?: string;
}

export function ohdoorRollingCommands(input: RollingDoorCommandInput): readonly Command[] {
  const typeValues: Record<string, string | number | boolean> = {
    "architecture.door_operation": "ROLLINGUP",
    ...(input.hoodHeightMm !== undefined ? { [OHDOOR_PARAM.hoodHeightMm]: input.hoodHeightMm } : {}),
    ...(input.hoodDepthMm !== undefined ? { [OHDOOR_PARAM.hoodDepthMm]: input.hoodDepthMm } : {}),
    ...(input.guideWidthMm !== undefined ? { [OHDOOR_PARAM.guideWidthMm]: input.guideWidthMm } : {}),
    ...(input.guideDepthMm !== undefined ? { [OHDOOR_PARAM.guideDepthMm]: input.guideDepthMm } : {}),
    ...(input.slatHeightMm !== undefined ? { [OHDOOR_PARAM.slatHeightMm]: input.slatHeightMm } : {}),
    ...(input.operator !== undefined ? { [OHDOOR_PARAM.operator]: input.operator } : {}),
    ...(input.operatorSide !== undefined ? { [OHDOOR_PARAM.operatorSide]: input.operatorSide } : {}),
    ...(input.operatorVoltageV !== undefined ? { [OHDOOR_PARAM.operatorVoltageV]: input.operatorVoltageV } : {}),
    ...(input.operatorPhase !== undefined ? { [OHDOOR_PARAM.operatorPhase]: input.operatorPhase } : {}),
    ...(input.operatorHp !== undefined ? { [OHDOOR_PARAM.operatorHp]: input.operatorHp } : {}),
    ...(input.operatorVa !== undefined ? { [OHDOOR_PARAM.operatorVa]: input.operatorVa } : {}),
    ...(input.headroomMm !== undefined ? { [OHDOOR_PARAM.headroomMm]: input.headroomMm } : {}),
    ...(input.backroomMm !== undefined ? { [OHDOOR_PARAM.backroomMm]: input.backroomMm } : {}),
    ...(input.sideroomLeftMm !== undefined ? { [OHDOOR_PARAM.sideroomLeftMm]: input.sideroomLeftMm } : {}),
    ...(input.sideroomRightMm !== undefined ? { [OHDOOR_PARAM.sideroomRightMm]: input.sideroomRightMm } : {}),
    ...(input.operatorServiceMm !== undefined ? { [OHDOOR_PARAM.operatorServiceMm]: input.operatorServiceMm } : {}),
    [OHDOOR_PARAM.planningBasis]: input.planningBasis ?? OHDOOR_DEFAULT_BASIS,
  };

  const out: Command[] = [];
  if (input.createType !== false) {
    out.push({
      type: "create_element_type",
      typeId: input.typeId,
      name: input.typeName ?? "Rolling coiling overhead door",
      classId: OHDOOR_CLASS.rolling,
      forKinds: ["opening"],
      size: { widthMm: input.widthMm, heightMm: input.heightMm },
      values: typeValues,
    });
  }
  out.push(
    {
      type: "create_hosted",
      elementId: input.elementId,
      kind: "opening",
      openingType: "door",
      hostId: input.hostId,
      mark: input.mark,
      s: input.s,
      side: input.side ?? 1,
      typeId: input.typeId,
      size: { widthMm: input.widthMm, heightMm: input.heightMm },
    },
    { type: "set_element_class", elementIds: [input.elementId], classId: OHDOOR_CLASS.rolling },
  );
  return out;
}
