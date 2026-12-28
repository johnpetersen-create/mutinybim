// SPDX-License-Identifier: Apache-2.0
export { frameRoof, isConvex, planeZ, ROOF_SAWN_MAX_MM, roofCutList, roofSchedule, type RoofCutRow, type RoofFacetInput, type RoofFramingInput, type RoofFramingResult, type RoofMember, type RoofOpeningInput, type RoofPlane, type RoofRafterOverride, type RoofRidgeInput, type RoofRole, type RoofScheduleRow, type RoofStock, type RoofSupportInput } from "./roof-framing-members";
export { encodeRoofSaved, isRoofFraming, missingRoofSettings, readRoofSettings, ROOF_FRAMING_CATEGORY, ROOF_FRAMING_CLASS, ROOF_KEYS, ROOF_PART_KEYS, ROOF_TEXT_MAX, roofFramingParameters, roofPartParameters, roofSettingValues, type ReadRoofSettings, type RoofFramingSettings, type RoofOpeningOverride, type RoofRidgePosts, type SavedRoofFraming, roofSetsByRoof } from "./roof-framing-settings";
export { convexLess, matchCorners, visibleFacets, type JoinedRoof, type VisibleFacet } from "./joined-roofs";
export { placed as placedRoofMember, ROOF_BEARING_TOLERANCE_MM, roofFramingOf, roofMemberId, type PlacedRoofMember, type RoofFramingRead } from "./roof-framing-from-model";
export { framedSurfaceOf } from "./framed-surface";
export { planRoofFramingSave, planRoofFramingUnsave, roofPartPlan, savedRoofPartIds, type RoofFramingSavePlan } from "./roof-framing-save";
export { ROOF_FRAMING_BODY, ROOF_FRAMING_PLAN_GRAPHICS } from "./roof-framing-views";
export { ROOF_FRAMING_CLASH_RULE_ID, ROOF_FRAMING_INPUTS_RULE_ID, ROOF_FRAMING_REVIEW_RULE_ID, roofMemberConvex } from "./roof-framing-checks";
export { ROOF_FRAMING_BLOCK_DEPENDENCY, ROOF_FRAMING_SHEET, ROOF_FRAMING_SHEET_ID, roofFramingSheetSpec } from "./roof-framing-sheet";
export { RAFTER_TIE_GEOMETRY_KEYS, RAFTER_TIES_CALC, RAFTER_TIES_CALC_ID, RAFTER_TIES_EXAMPLE, RAFTER_TIES_NOT_CHECKED, RAFTER_TIES_REVIEW, RAFTER_TIES_VERSION, rafterTieForces, rafterTiesSchema, runRafterTies, type RafterTieForces, type RafterTiesInput } from "./rafter-ties";
export { rafterTieGeometryOf, type RafterTieGeometry } from "./rafter-tie-geometry";
export type { RoofTrussFit } from "../truss-fit";
