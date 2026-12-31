export { ifcOccurrenceKind, isLinkedSpace, linkedIfcKind, linkedServiceKind, summarizeLinkedModels, type IfcOccurrence, type LinkedModelSummary, type LinkedServiceKind } from "./linked-models";
export { SURFACE_FACE_POINT, SURFACE_FACE_ROLES, KERNEL_SURFACE_FACE_ROWS, elementLevel, faceExtent, faceHoldsUp, isRoofSlab, surfaceFaceKinds, surfaceFaceRow, surfaceFaceRowProblems, type FacePair, type SurfaceFaceRole, type SurfaceFaceRow } from "./faces";
export { RoofHoles, convexPiecesOf, sharedPieces, type RoofHole, type RoofHoleFill } from "./roof-holes";
export { linkedFacesUsable, linkedTopAt } from "./linked-roofs";
export { linkedBodyBounds, highestRoofAt, highestRoofTopAt, structureAboveAt, surfacesAt, type HighestRoof, type LinkedStraightBody, type LinkedSurfaceElement, type LinkedSurfaceSource, type LinkedSystem, type RoofTopAt, type StructureAbove, type SurfaceAt, type SurfaceOrigin, type SurfaceRole, type SurfacesAtResult, type SurfacesTarget } from "./surfaces-at";
export { structureUndersideFlat, wallHeadMaterial, wallHeadStations, type WallHeadStation } from "./wall-head-gap";
export {
  extractLinkedOpenings,
  extractLinkedSpaces,
  extractLinkedWalls,
  matchesLinkedSource,
  snapToLinkedWallFace,
  linkedWallAtCut,
  linkedPlanFrame,
  resolveLinkedWallHost,
  type LinkedExtractOptions,
  type LinkedFootprintSource,
  type LinkedOpening,
  type LinkedOpeningExtractOptions,
  type LinkedOpeningKind,
  type LinkedSpace,
  type LinkedWallSegment,
  type LinkedWallSnap,
  type LinkedWallSnapOptions,
} from "./linked-geometry";
export { uncoveredRoofSpans, type RoofUncoveredSpan } from "./roof-junction-plan";
export {
  legacyFaceLevels,
  measureVerticalFaceContact,
  planColumnHeadCutForTarget,
  type FaceContactWitness,
  type LowerContactFace,
  type PlanColumnHeadCutOptions,
  type PlanColumnHeadCutResult,
  type PlannedColumnCorner,
  type VerticalFaceContact,
  type VerticalFaceContactOptions,
} from "./vertical-face-contact";
export { measureRoofJunctionClearance, type RoofJunctionClearance, type RoofJunctionWitness } from "./roof-junction-clearance";
export {
  measureFloorJunctionClearance, measureWallTopSlabClearance, slabCutKinds, slabMaterialProblem,
  type FloorJunctionClearance, type FloorJunctionWitness, type WallTopSlabClearance, type WallTopSlabWitness,
} from "./floor-junction-clearance";
export {
  measureFloorContactCoverage,
  type FloorContactBindingKind, type FloorContactCoverageOptions, type FloorContactCoverageResult,
  type FloorContactEnd, type FloorContactFace, type FloorContactIntent, type FloorContactSpanRange,
  type FloorContactStatus, type FloorContactWitness, type UnsupportedContactKind, type UnsupportedContactSpan,
} from "./floor-contact-span";
