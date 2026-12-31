// SPDX-License-Identifier: Apache-2.0
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { MASTER_TAKEOFF_READ } from "./master-takeoff";
import { MODELING_SCOPE_ADVISOR_CALC, PROJECT_STARTERS_READ } from "./starters";

export {
  adviseModelingScope,
  MODELING_SCOPE_ADVISOR_CALC,
  MODELING_SCOPE_ADVISOR_CALC_ID,
  MODELING_SCOPE_ADVISOR_EXAMPLE,
  modelingScopeAdvisorInput,
  PROJECT_STARTERS,
  PROJECT_STARTERS_BY_TYPE,
  PROJECT_STARTERS_READ,
  PROJECT_STARTERS_READ_ID,
  PROJECT_TYPES,
  readProjectStarters,
  type ModelingScopeAdvisorInput,
  type ModelingScopeAdvisorResult,
  type ModelingScopeRecommendation,
  type ProjectStarter,
  type ResidentialProjectType,
  type StarterRuleEntry,
  type StarterRuleKind,
  type StarterRuleSource,
} from "./starters";

export {
  computeMasterTakeoff,
  MASTER_TAKEOFF_READ,
  MASTER_TAKEOFF_READ_ID,
  type MasterTakeoffDefaults,
  type MasterTakeoffResult,
  type MasterTakeoffRow,
  type MasterTakeoffScopeKind,
} from "./master-takeoff";

export const STARTERS_TAKEOFF_CALCS = [MODELING_SCOPE_ADVISOR_CALC] as const;
export const STARTERS_TAKEOFF_READS: readonly PackReadDef[] = [PROJECT_STARTERS_READ, MASTER_TAKEOFF_READ];
