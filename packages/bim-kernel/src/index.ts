export * from "./types";
export * from "./store";
export * from "./geometry";
export * from "./math/affine-2d";
export * from "./placement-counts";
export * from "./display-units";
export { lengthLabelSchema, lengthLabelText, type LengthLabel } from "./length-label";
export * from "./model";
export { modelEnvelopeSchema, readModelSnapshot } from "./model-snapshot";
export {
  auditModelExternalAssets,
  createPortableNativePackage,
  FORBIDDEN_PORTABLE_TOP_LEVEL_KEYS,
  PORTABLE_NATIVE_PACKAGE_FORMAT,
  PORTABLE_NATIVE_PACKAGE_SCHEMA_VERSION,
  PORTABLE_PACKAGE_LIMITS,
  PORTABLE_PACKAGE_MODEL_ID,
  portableNativePackageSchema,
  readPortableNativePackage,
  serializePortableNativePackage,
  SUPPORTED_PORTABLE_ASSET_FORMATS,
  type CreatePortableNativePackageInput,
  type DecodedPortableAsset,
  type PortableAssetEntry,
  type PortableAssetIssue,
  type PortableAssetIssueKind,
  type PortableNativePackage,
  type PortableNativePackagePayload,
  type PortablePackageAssets,
  type PortablePackageMeshInput,
  type PortablePackageReadErrorCode,
  type PortablePackageReadResult,
  type PortablePackageScope,
  type PortablePackageSource,
  type ReadPortableNativePackageOptions,
} from "./portable-package";
export type { StoryRead } from "./story-reads";
export * from "./topology";
export * from "./derived";
export * from "./tree-network";
export * from "./kinds";
export * from "./validate";
export { finishSteps, inBlocks, type Steps } from "./steps";
export { onTimedWork, timedSteps, timedWork, type WorkPiece } from "./work-clock";
export * from "./validate-state";
export * from "./solver";
export * from "./commands";
export { starterModel } from "./starter-model";
export * from "./parts";
export * from "./straight-slider";
export * from "./saved-operations";
export * from "./part-model/travel-contact";
export * from "./services";
export * from "./ids";
export * from "./derived-id";
export { isReadonlyArray } from "./is-readonly-array";
export { editDistance } from "./edit-distance";
export * from "./part-commands";
export { planWallFacePartCopy, wallFacePartCopyInputSchema, type WallFacePartCopyBasis, type WallFacePartCopyInput, type WallFacePartCopyOptions, type WallFacePartCopyPlan } from "./part-model/storey-wall-face-copy";
export * from "./part-model";
export * from "./part-mount";
export * from "./part-lying";
export * from "./part-placed";
export * from "./part-visual";
export * from "./part-model/intake-hood";
export * from "./mounting-plane";
export * from "./routing/flex";
export * from "./routing/levels-across";
export * from "./routing/end-measurement";
export * from "./library/builtin";
export * from "./library/part-hosting";
export * from "./library/product";
export * from "./library/refresh";
export * from "./library/revit-convert";
export * from "./canonical";
export { copyPlainData, isPlainData } from "./plain-data";
export * from "./partition";
export * from "./disciplines";
export * from "./responsibility";
export * from "./authorship";
export { assetDatumCommands, assetEnvelopeWallElementId, assetPlaneElementId, planAssetEnvelopes, planAssetEnvelopeWalls, planAssetMembers, planAssetRegeneration } from "./coordination/asset-placement";
export type {
  AssetEnvelopeCut, AssetEnvelopeGrade, AssetEnvelopePlane, AssetEnvelopeReferenceReason,
  AssetEnvelopeWallBody, AssetEnvelopeWallCoverBinding, AssetEnvelopeWallCut, AssetEnvelopeWallInput,
  AssetEnvelopeWallReferenceReason, AssetEnvelopeWallSegment, AssetEnvelopeWallStation,
  GeneratedAssetEnvelope, GeneratedAssetEnvelopeWall,
} from "./coordination/asset-envelope";
export { compareAssetBases, generateAssetBasis, type AssetDesignBasis, type GeneratedAssetBasis } from "./coordination/asset-basis";
export * from "./coordination/project-intake";
export * from "./coordination/blocking-inputs";
export * from "./coordination/source-intake";
export * from "./coordination/project-template";
export * from "./assistant-selection";
export * from "./branches";
export * from "./import";
export * from "./change-orders";
export * from "./changeset";
export * from "./warm";
export * from "./reference";
export * from "./ifc-display-class";
export * from "./reference-display";
export * from "./drawing/sheet";
export { rectangleLinework, type LineworkRectangle, type FlatLineworkSegment } from "./drawing/rectangle-linework";
export * from "./drawing/svg";
export { drawingCaps, drawingText, unitSymbolRanges, withDrawingCapitals } from "./annotation/drawing-caps";
export { printedScene } from "./drawing/printed-scene";
export * from "./documents";
export * from "./documents/sheet-citations";
export * from "./section-cut";
export * from "./documents/component-catalog";
export * from "./documents/spec-census";
export * from "./documents/metrics-package";
export * from "./documents/anonymised-facts";
export * from "./documents/change-summary";
export * from "./documents/location-density";
export * from "./commands/views";
export * from "./commands/batch";
export * from "./schedules/schedule";
export { phaseMembership } from "./schedules/phase";
export * from "./schedules/definition";
export { SCHEDULES_LIST_FILTERS_FEATURE, isListFilter, scheduleExclusions } from "./schedules/filter-list";
// The schedule engine is on `@permitzip/bim-kernel/schedules` (round 13): schedules open on demand, so the first download leaves it out.
export * from "./schedules/paper";
export * from "./schedules/sections";
export { SCHEDULE_COLUMN_MAX_MM, SCHEDULE_COLUMN_MIN_MM, clampScheduleColumnWidth, scheduleViewColumns, type ScheduleViewColumn } from "./schedules/view";
export * from "./layout/sheet-layout";
export * from "./layout/one-line";
export { elementInCrop, elementsDrawnInView } from "./drawing/element-in-crop";
export * from "./drawing/views";
export * from "./drawing/staged-iso";
export * from "./drawing/graphic-style";
export * from "./drawing/graphics-profile";
export { BREAKABLE_SHAPES, BREAK_CUT_SYMBOL } from "./drawing/break-cuts";
export * from "./drawing/linked-3d";
export * from "./drawing/plan-visibility";
export { hasPartPlanSymbol, planSymbolResize, type SymbolSizeAxis } from "./drawing/part-outline";
export { planBoxOf, reachesPlanBox, type PlanBox } from "./drawing/plan-bounds";
export { liftTextOverColour, overlayLabelWriter } from "./drawing/text-over-colour";
export * from "./drawing/sheet-proof";
export * from "./drawing/tag-audit";
export * from "./drawing/set-proof";
export * from "./drawing/schedule-review";
export * from "./drawing/printed-items";
export * from "./drawing/print-hash";
export { STANDARD_SHEET_CAP_RATIO, sheetTextFamily, usesCourier } from "./drawing/printed-text";
export * from "./drawing/title-block-definition";
export * from "./drawing/title-block-bindings";
export * from "./drawing/inline-picture";
export * from "./drawing/title-block";
export * from "./drawing/title-block-fit";
export * from "./project-parameters";
export * from "./project-publication";
export * from "./construction/calendar-review";
export * from "./construction/stage-at";
export * from "./construction/progress-baseline";
export * from "./annotation/keynotes";
export * from "./annotation/keynote-consistency";
export * from "./drawing/insulation";
export * from "./drawing/fitting-insulation-shell";
export { FaceIndex, planeOf, sectionProjector, signedArea, splitHidden, type Face, type ProjPoint } from "./drawing/projection";
export * from "./crop";
export * from "./view3d";
export * from "./walk/photo-camera";
export { closestSegmentPair3, convexFaceDistance3, sweepContact3 } from "./segment-distance3";
export { firstSegmentGap3 } from "./polygon-clip3";
export * from "./walk/place";
export * from "./walk/aisles";
export * from "./walk/words";
export * from "./walk/word-point";
export * from "./walk/areas";
export * from "./walk/carry";
export * from "./walk/game";
export * from "./walk/flight";
export * from "./walk/bind";
export * from "./walk/sight";
export * from "./walk/chase";
export * from "./walk/rules";
export * from "./walk/round";
export * from "./walk/course";
export * from "./walk/game-play";
export * from "./walk/share";
export * from "./reference-contact";
export * from "./commands/view3d";
export * from "./levels";
export * from "./linked-levels";
export * from "./reference-geometry";
export { OutlineGrid } from "./outline-grid";
export * from "./commands/levels";
export * from "./routing/types";
export * from "./routing/rules";
export * from "./routing/geometry";
export { barrelOverlapMm, type RunCylinder } from "./routing/cylinder-overlap";
export { BRANCH_PORT, OPPOSITE_BRANCH_PORT, DOUBLE_STATION_TOL_MM, doubleFamiliesOf, doubleFamilyFor, isDoubleBranch, singleFamilyOf } from "./routing/hosted-double";
export * from "./routing/topology";
export { previewRunDelete, type RunDeleteKept, type RunDeleteOpening, type RunDeletePiece, type RunDeletePreview, type RunDeleteTag } from "./routing/delete-preview";
export { collectHeightChange, type HeightChangeSet } from "./routing/height-change";
export { planBranchReconnect, type BranchReconnect, type BranchReconnectPlan } from "./routing/reconnect-branch";
export { collectRunLevelChange } from "./routing/run-level";
export * from "./routing/commands";
export { collectBranch } from "./routing/branch-system";
export * from "./routing/run-face";
export * from "./routing/last-resort";
export { routeFittingSlots, routeFittingSlotsFor } from "./routing/route-fitting-slots";
export * from "./routing/route-height";
export * from "./routing/connect-commands";
export * from "./routing/trim-align-commands";
export * from "./routing/flow-direction";
export * from "./routing/run-index";
export * from "./routing/validate";
export * from "./routing/takeoff-faces";
export * from "./routing/route-review";
export * from "./routing/route-basis";
export * from "./routing/derive";
export * from "./routing/terminal-flow";
export * from "./routing/fittings/library";
export * from "./routing/fittings/coefficients";
export * from "./routing/fittings/geometry";
export { spiralSeamProblem, spiralSeamValues } from "./routing/fittings/spiral-seam";
export { faceOpeningMesh } from "./routing/fittings/face-openings";
export * from "./routing/orientation";
export * from "./routing/pressure";
export * from "./routing/run-insulation";
export * from "./routing/fitting-commands";
export * from "./selection-scopes";
export * from "./routing/stretch-commands";
export * from "./routing/route-angles";
export * from "./routing/orthogonal-paths";
export * from "./routing/pipe/turn-angles";
export * from "./routing/fitting-follow";
export * from "./routing/pipe/specs";
export { inchesOfDn, nominalDn, nominalDnText, nominalPipeInches } from "./routing/pipe/nominal-size";
export { BUILTIN_PIPE_MATERIAL_CODES, pipeMaterialOf, pipeMaterialShortCode } from "./routing/pipe/material-rows";
export * from "./routing/pipe/design";
export * from "./routing/pipe/sizing-core";
export * from "./routing/pipe/families";
export * from "./routing/pipe/branch-takeoffs";
export * from "./routing/pipe/geometry";
export * from "./routing/pipe/gravity";
export * from "./routing/pipe/run-checks";
export * from "./routing/system-label";
export * from "./routing/pipe/commands";
export * from "./routing/system-graphics";
export * from "./routing/set-system-graphics";
export * from "./routing/run-line-code";
export * from "./annotation/rich-text";
export * from "./annotation/text-patch";
export * from "./annotation/text-layout";
export * from "./annotation/glyph-fallback";
export * from "./annotation/text-note";
export * from "./annotation/text-note-commands";
export * from "./annotation/annotations";
export * from "./annotation/anchor-resolution";
export * from "./annotation/leader-routing";
export * from "./drawing/leader-routes";
export * from "./drawing/annotation-composition";
export * from "./drawing/annotation-ref-check";
export * from "./annotation/view3d-anchors";
export * from "./annotation/auto-tag";
export * from "./annotation/auto-dimension";
export * from "./annotation/elbow-leader";
export * from "./annotation/elbow-layout";
export * from "./annotation/perpendicular-tag";
export * from "./annotation/tag-retarget";
export * from "./organization/typicals-totals";
export * from "./organization/typical-copies";
export * from "./annotation/tag-types";
export * from "./annotation/detailing";
export * from "./annotation/component-forms";
export * from "./annotation/detail-modify";
export * from "./annotation/detail-curves";
export * from "./annotation/detail-lines";
export * from "./annotation/detail-assemblies";
export * from "./annotation/detail-assembly-capture";
export * from "./annotation/detail-assembly-preview";
export * from "./annotation/detail-source";
export * from "./annotation/detail-source-state";
export * from "./annotation/drafting-migrations";
export * from "./schema-version";
export * from "./annotation/detail-snaps";
export * from "./drawing/detail-check";
export * from "./drawing/annotation-conflicts";
export * from "./drawing/detail-staleness";
export * from "./drawing/similar-details";
export { NOTE_FONT_CODEPOINTS, NOTE_FONT_FACES, NOTE_FONT_FILES } from "./annotation/font-metrics.generated";
export * from "./organization/model";
export { phaseStandingOf, type PhaseStanding, type Standing } from "./organization/standing";
export { explicitGroupMemberIds } from "./organization/members";
export * from "./organization/rules";
export * from "./organization/existing-conditions";
export { phaseOrderProblem, laterPhaseWork, laterPhaseWorkWarning, type PhaseWork } from "./organization/phase-order";
export * from "./organization/commands";
export * from "./organization/selection-scope";
export * from "./organization/setup";
export * from "./organization/interop";
export * from "./site";
export * from "./site-context-ingestion";
export * from "./site-grid-polygon";
export * from "./rendering-photometrics";
export * from "./solar";
export * from "./work-frame";
export * from "./commands/site";
export * from "./drawing/north";
export * from "./drawing/set-order";
export { availableViewName, floorPlanName } from "./drawing/view-name";
export { floorPlanRemoved, levelFloorPlans, type FloorPlansAsk, type LevelFloorPlans, type PassedOverFloor } from "./drawing/level-plans";
export * from "./view-mapping";
export * from "./connections";
export * from "./fields";
export * from "./schedules/forms";
export * from "./diagrams";
// Plumbing wave 1: load points, quantities, the trade-neutral catalog's starter plumbing library.
export * from "./quantities";
export * from "./quantities/input";
export * from "./load-points";
export * from "./effects/graph";
export * from "./effects/run";
export { effectReads } from "./effects/source-reads";
export * from "./effects/uses";
export * from "./lamps/lamps";
export * from "./part-model/clearance";
export * from "./part-model/grips";
export * from "./part-model/grip-shape";
export * from "./part-model/interaction-grip";
export * from "./walk/body";
export * from "./part-model/behaviors";
export * from "./part-model/behavior-point";
export * from "./part-model/drive";
export * from "./part-model/drive-follow";
export * from "./part-model/lean";
export * from "./part-model/load";
export { WALK_INSIDE_KEY, WALK_LETTERS, WALK_LIGHT_KEY } from "./walk/keys";
export * from "./walk/hearing";
export * from "./walk/mark";
export * from "./part-model/interactions";
export * from "./part-model/play";
export * from "./use/usable";
export * from "./play/face";
export { sentOf, type Decided } from "./play/named";
export { neverSeen } from "./play/values";
export { isUnseen } from "./play/answer-record";
export { playDisplayContext } from "./play/shown";
export { GuestViewUnavailable } from "./play/shown";
export { PLAY_MODEL_ID, makePlayCopy, playCopy, playStartView, updatePlayCopy, type PlayChange, type PlayCopy, type PlayLeftOut } from "./play/copy";
export * from "./use/settings";
export * from "./use/ride-schema";
export * from "./use/ride";
export { directReadsInPass, notingReads, ReadIndex, readingKinds, withElementReads, type ElementReads } from "./elements/reads";
export * from "./part-model/avatar";
export * from "./part-model/avatar-gait";
export { avatarSteps } from "./part-model/avatar-cycle";
export { AvatarFooting, groundTouch, type BodyPoints, type GroundTouch } from "./part-model/avatar-footing";
export { AvatarReach, type HeldPoint, type HeldPoints } from "./part-model/avatar-reach";
export * from "./spatial";
export * from "./host-review";
export * from "./commands/spatial";
export * from "./anchor-points";
export * from "./anchor-points-sheet";
export * from "./annotation/callouts";
export * from "./annotation/grid-heads";
export * from "./drawing/polygon-clip";
export * from "./annotation/figures";
export * from "./charts";
export * from "./organization/typicals";
export * from "./propose";
export * from "./commands/architecture";
export * from "./commands/rooms";
export * from "./registry";
export * from "./categories";

export * from "./placement";
export * from "./requirements";
export * from "./balance";
export * from "./spaces";
export { previewWallGapRepair, type WallGapEnd, type WallGapRepairPreview } from "./spaces/wall-gap-repair";
export * from "./surfaces";
export * from "./placement/slab-edge-thickening";
export * from "./hosting/wall-cuts";
export { recessNotes, recessProblems, type RecessProblem } from "./hosting/recess-problems";
export { flatSlabTopOffsetMm, footprintOverOpening, inSlabOpening, readableSlab, slabIsSloped, slabSlopeGradient, slabTop, slabTopAt, slabTopRange, type FootprintOverOpening, type SlabTop } from "./placement/slab-top";
export * from "./blocks";
export * from "./questions";
export * from "./submittals";
export * from "./validity";
export * from "./jurisdiction";
export * from "./findings";
export * from "./elements";
export * from "./routing/pipe/materials";
export * from "./revision-carry";
export { directTouchedIdsOf, recordDirectTouched } from "./command-core";
// Contract 1.4.0: requirements graph, ceilings, quantities and cost slots.
export * from "./graph/types";
export * from "./graph/source";
export * from "./graph";
export * from "./graph/sensitivity";
export * from "./ceilings/types";
export * from "./ceilings";
export { soffitSkirtBodies } from "./drawing/soffit-skirt";
export { ceilingBody, slabEdgeBodies } from "./drawing/layer-bodies";
export * from "./commands/copy-to-levels";
export * from "./qto/types";
export * from "./qto";
export { trailingNumberSequence } from "./trailing-number";
export * from "./checklists";
export * from "./commissioning";
export * from "./drawing/issue-variants";
export * from "./drawing/deliverable-matrix";
export * from "./drawing/deliverable-approval";
export * from "./drawing/record-set";
export * from "./drawing/phase-readiness";
export * from "./drawing/review-assignment";
export * from "./drawing/review-assignment-records";
// Authoring helpers for add-ons: field-provider writers and readers, form-schedule grids, room-outline geometry.
export { pushTo } from "./collections";
export { csvCells, csvLine, csvList, csvListItems, csvPlain, csvTable } from "./csv-cells";
export * as fieldProviderSupport from "./fields/providers/support";
export * as formScheduleSupport from "./schedules/forms/support";
export * as outlineGeometry from "./propose/perimeter";
export type { Perimeter } from "./propose/perimeter";
// Contract 1.10.0 (round 12 wave 0): catalog record types, diagram layouts, view graphics,
// source candidates and translate faces, kind row faces, rating kinds, route constraints,
// fitting families and mirrored typicals. Calculation sheets, design limits, picture intake,
// rating kinds with route constraints, and typical-to graphics with assembly stubs are on their
// own subpaths (`/calc-sheets`, `/policy`, `/intake`, `/rated-routes`, `/typicals`).
export * from "./catalog/entry-point";
export * from "./layout/diagram-layout-point";
export * from "./layout/view-graphics-point";
export { PartLabelIndex, drawPartClearancesBatch, drawPartSymbol, drawRunFitting, drawRunSegment, partPlanOutline, type BatchedClearanceZone, type DrawPartSymbolOptions, type FillFn, type PartLabelBox, type PartLabelStore, type PlanOutline, type UnresolvedPartMark } from "./drawing/runs";
export type * from "./connections/faces";
export type * from "./registry/kind-row-faces";
export { kindRowFaceProblems } from "./registry/kind-row-faces";
export * from "./registry/fitting-family-point";
// Contract 1.11.0 (round 13 wave 0): datums, line joins, host voids, bounding
// elements, bounded / nested spaces and separation lines, boundary facts, IFC
// relationships, connector faces, connection fields, gravity outfalls and
// diagram selection. Firm lookup tables are on `/policy`.
export * from "./datums/point";
export * from "./joins/point";
export * from "./hosting/void-point";
export * from "./spaces/boundaries/point";
export * from "./spaces/nesting";
export * from "./spaces/separators";
export * from "./spaces/boundary-facts";
export * from "./spaces/similar-spaces";
export * from "./spaces/space-assemblies";
export * from "./export/ifc-relation-point";
// IFC GlobalIds: the IFC writer gives them, the BCF import preview matches them (#2273).
export * from "./ifc-ids";
export * from "./connections/connector-faces";
export * from "./catalog/connection-field-point";
export * from "./networks/outfall-point";
export * from "./diagrams/selection";
// Contract 1.12.0 (round 14 wave 0): add-on library rows, the diagram layout row reader,
// rated segments that don't bound rooms, tap offsets across a face and parts inserted on a run.
export * from "./library/rows-point";
export * from "./library/schedule-templates";
export { layoutRowFor } from "./diagrams/evaluate";
export * from "./routing/insert-part";
export * from "./registry/class-plan-graphics-point";
export * from "./elements/section-parameter-point";
export * from "./connections/run-faces";
export * from "./elements/create-feature";
export * from "./elements/type-reach";
export * from "./datums/rows";
export { REFERENCE_PLANE_KIND, isReferencePlane, referencePlaneLabel, type ReferencePlane as DatumReferencePlane } from "./datums/reference-plane";
export * from "./datums/grid-labels";
export * from "./datums/layout-points";
export * from "./datums/layout-points-sheet";
export * from "./datums/site-zones";
export * from "./datums/safety-zone-policy";
export * from "./datums/grid-curve";
export * from "./datums/grid-location";
export { PLACEMENT_MAX_OFFSET_MM } from "./placement/geometric";
export { CREATE_MAX_BASE_OFFSET_MM, ELEMENT_LABEL_MAX_LENGTH, createCommandSchemas, CREATE_COMMAND_TYPES, isCreateCommand, type CreateCommand } from "./elements/create";
export { wallEndAttachmentContact, lineJoinsOf, lineMeetingsOf, type EndMeeting, type FaceMeeting, joinsChangeNothing, joinLinesNear, JOIN_TOLERANCE_MM, type LineJoins, type WallEndAttachmentContact } from "./joins/solve";
export { WALL_JOIN_ROW, JOIN_PRIORITY_KEY } from "./joins/rows";
export { lineJoinPlanGraphics } from "./joins/plan";
export { openingBottomOffsetMm, sillFromLevel, hostVoidsOf, planHostHoles, voidAreaM2, hostSolidBlocks, rectangularHostCutter, hostElevation, planGapsOf, wallLayerVolumesM3, PLAN_CUT_HEIGHT_MM, type HostBlock, type HostElevation, type WallLayerVolumes } from "./hosting/voids";
export { LAYER_JOINT_MAX_SCALE } from "./joins/layer-joints";
export { framedBlocksOf, framedLayoutOf, type FramedBlocks, type FramedLayout, type FramedPiece, type FramedSettings, type FramedSpan } from "./hosting/framed-layout";
export { JAMB_AT_END_MM, OPENING_COMBINE_KEY, OPENING_CUT_KEYS, OPENING_PAST_TOP_KEY, openingRunsPastTop, openingsCombine, OPENING_VOID_ROW, OPENING_SHAPE_KEY, OPENING_SILL_KEY, hostLineOf, openingCutOf, openingCutValuesProblem, openingHoleProblem, openingHoleSpan, openingSillMm, openingSillProblem, type OpeningCut, type OpeningCutSide } from "./hosting/rows";
export { type KindCreateFace, type KindCreateInput, type KindCreateValueDef, KIND_CREATE_PLACEMENTS, kindCreateValueMax } from "./registry/kind-row-faces";
export { hostedIds, hostIdOf } from "./qto/hosted";
export { describedRecordWords, recordsDescribing } from "./kinds/describes";
export { OPENING_KEEP_OUT_RULE, openingKeepOutZones } from "./opening-keep-out";
// Contract 1.47.0: domain-neutral clearance zones by class (`kernel.class_clearances`).
export * from "./kinds/class-clearances-point";
// Contract 1.13.0 (round 15, A15): bodies by class (`kernel.class_solids`), with a see-through `glazing` look.
export * from "./kinds/class-solids-point";
// Round 15 (A15): the live plan draws the same plan graphics the printed drawing draws.
export { planGraphicsOf, planGraphicsContext, planKeyOf, graphicSegments, rectCorners } from "./drawing/plan-graphics";
// Contract 1.13.0 (round 15 wave 0): connect into a run, the solid program (part model schema 2),
// sheet sets, schedule edit steps, library views and the round's peer feature ids.
export * from "./routing/connect-into";
export * from "./part-model/schema-2";
// Part model schema 3: bodies, joints and closures (a part that moves), with every schema version's union and guards.
export * from "./part-model/schema-3";
export * from "./commands/sheet-sets";
export * from "./commands/document-steps";
export * from "./contract-features";
// Nov 7 follow-ups: a line-placed body's top tied to a level (a wall up to Level 2).
export * from "./placement/top-tie";
// Nov 8: a wall's top and base bound to surfaces (the structure above, a ceiling, a roof, the floor under it).
export * from "./placement/surface-bind";
export { followSurfaceEdits } from "./placement/surface-follow";
export * from "./placement/anchor";
export { followAnchors } from "./placement/anchor-follow";
export { anchorCommandSchemas, type AnchorCommand } from "./placement/anchor-commands";
export * from "./placement/anchor-read";
export { surfaceBindingSchema, toBinding } from "./elements/create";
export { joinLinesInBox } from "./joins/solve";
// Nov 7 follow-ups: starter element types an add-on ships, adopted by the drawing that names one.
export * from "./elements/starter-types";
export * from "./elements/field-review";
export * from "./elements/completion";
// Nov 7 follow-ups: drag one end of a wall (or any joinable line); the lines joined at that end follow.
export { lineEndCommandSchemas, isLineEndCommand, type LineEndCommand } from "./joins/end-commands";
export { joinedEndFollowers, carryJoinedEndsOfReshape } from "./joins/carry";
// Shared material definitions (`kernel.material` v1): 2D plan/section poché and 3D appearance.
export * from "./materials";
export * from "./materials/surface";
export { wallExteriorSide } from "./materials/wall-side";
export { drawingCommand, drawOnPart, finishPainting, ownTypeName, paintRoom, partFinish, partFinishes, strokeMark, type DrawnFor, type PaintBrush, type PartDrawing } from "./materials/draw-on-part";
export { PICTURE_LIMITS, readPictureFile, type PictureFile, type PictureMime } from "./picture-bytes";
// Sheet review markups: non-printing felt-tip marker & highlighter ink on sheets (`documents:sheet_markups`).
export * from "./annotation/markups";
export * from "./annotation/markup-owners";
export * from "./annotation/markup-commands";
// Station-elevation profile views (`views:profile`), graphic scale bars, and survey/plan annotation primitives.
export * from "./drawing/profile-view";
export {
  type CorridorMeshInput, type CorridorSectionSegment, type CorridorCrossSectionStrip,
  type DevelopedElevationEnvelope, type ChainageFilterableElement, sliceCorridorCrossSections,
  projectDevelopedElevation, buildAlignmentProfileBands, filterElementsByChainage,
} from "./drawing/corridor-sections";
export * from "./drawing/scale-bar";
export * from "./annotation/survey-primitives";
// Async analysis-run metadata, deterministic fingerprinting, and O(touched) staleness (#306).
export * from "./analysis";
export * from "./analysis/weather-asset";
export * from "./requirements/scenario";
// Generic 1D/2D piecewise-linear lookup tables (`TableLookup`).
export * from "./math/stretches";
export { intervalsAtMost } from "./math/equal-intervals";
export * from "./math/table-lookup";
export { geometryAt } from "./math/geometry-index";
export * from "./math/complete-sum";
export * from "./performance";
export * from "./part-model/sections";
export * from "./part-model/schematic";
export * from "./diagrams/schematic-glyphs";
// Generic 3D swept-disk geometry (filleted 3D polylines -> watertight tube meshes).
export {
  type SweptDiskArc, type SweptDiskPath, validSweptDiskRadii, type SweptDiskMesh,
  type SweptDiskTessellationOptions, type SweepChord, sweptDiskChords, sweptDiskArcs, sweptDiskBends, sampleSweptDiskCenterline,
  sweptDiskPathLengthMm, sweptDiskBoundsMm, tessellateSweptDisk,
} from "./math/swept-disk";
// Generic 3D infrastructure alignment geometry (clothoids, vertical curves, cant, linear placements).
export {
  type Vec3Mm, type HorizontalCurveKind, type HorizontalAlignmentSegment, type VerticalCurveKind,
  type VerticalAlignmentSegment, type CantCurveKind, type CantAlignmentSegment, type StationEquation,
  type Alignment3dSpec, type CantReferenceMode, type LinearPlacement, type EvaluatedHorizontal2d,
  type EvaluatedVertical, type EvaluatedCant, type AlignmentFrame3d, evaluateHorizontalSegment,
  alignment3dLengthMm, evaluateHorizontal2d, evaluateVertical, evaluateCant, stationAtDistanceMm,
  evaluateAlignmentFrame, alignmentSampleDistances, sampleAlignment3d,
} from "./math/alignment-3d";
// Multi-loop variable-section loft & alignment sweep solids (hollow box girders, decks, parapets).
export {
  type SectionFrame3d, type SectionedStation, type SectionedSolidMesh, type AlignmentProfileStation,
  correspondingSectionProfiles, interpolateSectionProfile, triangulateProfileLoops, closedTriangleMeshVolumeM3,
  computeTriangleMeshVolumeM3, signedTriangleMeshVolumeM3, signedClosedTriangleMeshVolumeM3, tessellateSectionedSolid, sweepSectionAlongAlignment,
} from "./math/sectioned-solid";
export * from "./drawing/reviewed-title-block";
export * from "./drawing/audience-issue";
export * from "./drawing/external-plot";
// Unified Record Bedrock: typed cross-record links, party-scoped private notes, universal evidence, PE-issued deliverables & unified Storybook.
export * from "./graph/record-bedrock";
export * from "./graph/audience-projection";
export * from "./graph/ontology-schema";
export * from "./graph/ontology";
export { inProcessModel } from "./graph/in-process-model";
export * from "./drawing-setup";
export * from "./model-change";
export * from "./graph/model-diff";
export * from "./graph/as-built-differences";
export * from "./graph/feedback-log";
export * from "./drawing/sheet-impact";
export * from "./graph/unified-storybook";
export { recordValidityOf, registerBedrockRelianceSources } from "./validity/record-reliance";
export * from "./coordination/technical-room-fit";
export type { TechnicalRoomRemoval, TechnicalRoomRemovalCheck } from "./coordination/technical-room-removal";
export * from "./coordination/element-removals";
export * from "./coordination/register-crosswalk";
export * from "./coordination/pcf-reference";
export * from "./coordination/handoff-source";
// Field-level 3-way merge, conflict resolution & command/proposal rebase primitives.
export { hasMergeResolutionValue, MAX_MERGE_RESOLUTIONS, MAX_MERGE_INTO_CHOICES, mergeIntoResolutionsInputSchema, mergeResolutionInputSchema, mergeResolutionsInputSchema } from "./branches/merge-types";
export { expandMergeIntoResolutions, groupedKeepRefusal, type ExpandedMergeIntoResolutions } from "./branches/merge-into";
export { threeWayMerge, resolveThreeWayMerge, landMergePart, mergeParts, partDeltaDigest } from "./branches/merge";
export type {
  ConnectionChanges,
  ElementAt,
  LandingPlan,
  MergeConflict,
  MergeConflictKind,
  MergeFieldConflict,
  MergeIntoKeepGroup,
  MergeIntoResolutionInput,
  MergePart,
  MergeProposal,
  MergeResolution,
  MergeWrite,
  PartVerdict,
  PartWait,
  ThreeWayMerge,
} from "./branches/merge-types";
export * from "./branches/rebase";
export * from "./branches/history-graph";
export * from "./branches/revision-status";
// Dated coordination over explicitly supplied, content-pinned native models.
export * from "./coordination/federation";
export * from "./coordination/federation-scene";
export * from "./coordination/connector-fit";
export * from "./coordination/native-subsystems";
// Shared revision-carried 3D spatial occlusion, convex visibility culling & surface-material index.
export * from "./spatial-occlusion";
export * from "./sightline";
export * from "./through";
// Paths of travel across a level: the bodies in a height band, and routes past them checked exactly.
export * from "./circulation";
export { kindBodyBox, kindHasBody } from "./drawing/solids";
// Active model-level jurisdiction & code_of_record.<domain> determination reader.
export { readActiveCodeAdoptions, recordedModelCode, type ActiveCodeAdoption, type ModelCodeAdoptionRecords } from "./basis/code-adoptions";
export {
  isBentOutlineCorners, isPlanOutlineCorners, outlineChords, type OutlineCorner, samePlanBoundary, outlineProblem as planOutlineProblem, unionPolygons as unionPlanOutlines, unionRegion as unionPlanRegion,
  containsPoint as planOutlineContains, SNAP_MM as PLAN_OUTLINE_SNAP_MM,
  OUTLINE_MIN_VERTICES as PLAN_OUTLINE_MIN_VERTICES, OUTLINE_MAX_VERTICES as PLAN_OUTLINE_MAX_VERTICES,
  MIN_AREA_MM2 as PLAN_OUTLINE_MIN_AREA_MM2, type UnionResult as PlanUnionResult, type RegionResult as PlanRegionResult,
} from "./placement/outline-union";
export { planStock, splitStockLength, type StockInput, type StockPiece, type StockPlan, type StockStick } from "./stock/stock-plan";
export { areaConvexPieces, clipConvexHalfPlane, convexStripSpan, convexIntersectionArea, forEachRingEdge, isConvexRing, signedPolygonArea, subtractPlanPrisms, type PlanPrism, type PlanPoint } from "./placement/area-pieces";
export { joinPlanPieces, wholePlates } from "./placement/join-pieces";
export { wallBaseAtMm } from "./placement/wall-span";
export { coverFace, type CoveredFace } from "./drawing/cap-triangles";
export { areaRingsProblem, roundBore } from "./placement/area-holes";
export { insetPlanOutline, type InsetResult as PlanInsetResult } from "./placement/outline-inset";
export { mixPoints, type MixKind, type MixPoint, type MixPointsResult } from "./placement/mix-points";
export { PATH_POINT_SLACK_MM, pathPoints, type PathPoint, type PathPointsResult, type PathPointsSpec, type PathSide } from "./placement/path-points";
export { fillPoints, type FillPoint, type FillPointsResult, type FillPointsSpec } from "./placement/fill-points";
export { planAreaCoverage, planUnionAreaMm2, type PlanAreaCoverage } from "./placement/plan-coverage";
export {
  DEFAULT_SURFACE_COVERAGE_TOLERANCE_MM2,
  MAX_SURFACE_COVERAGE_CORNERS,
  MAX_SURFACE_COVERAGE_EXCLUSIONS,
  MAX_SURFACE_COVERAGE_FINISHES,
  surfaceCoverageConfirmationSchema,
  surfaceCoverageTargetRecordId,
  surfaceCoverageTargetSchema,
  type SurfaceCoverageAreaTarget,
  type SurfaceCoverageConfirmation,
  type SurfaceCoverageTarget,
  type SurfaceCoverageZoneSpec,
} from "./placement/surface-coverage-types";
export {
  SURFACE_COVERAGE_SLAB_CLASS_POINT,
  evaluateSurfaceCoverage,
  surfaceCoverageRefusal,
  type SurfaceCoverageEvalOptions,
  type SurfaceCoverageEvalSpec,
  type SurfaceCoverageResult,
  type SurfaceCoverageSlabClassRow,
} from "./placement/surface-coverage";
export { convexPlanUnionRings, sweptPlanRings } from "./placement/convex-plan-union";
// Saved 3D view lighting, solar time, HDRI, exposure, and site-context atmosphere state.
export * from "./view-atmosphere";
export * from "./camera-path";
export * from "./flythrough";
export * from "./presentation-template";
export * from "./drawing/spec-sheet";
// Configurable spatial containment and routing-zone policy rules.
export * from "./policy/routing-zones";
// Inherited edit-lock policy, indirect write validation, and checkpoint feasibility evaluation.
export * from "./policy/edit-locks";
export * from "./policy/feasibility";
export * from "./discard-branch-changes";
export * from "./words";
// Linked point clouds: a bounded LAS sample, a plan cut, wall candidates and a deviation check (#2272).
export * from "./survey";
