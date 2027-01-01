import { STRUCTURAL_PLAY_VALUES } from "./play";
import { FLOOR_FRAMING_PLAY_VALUES } from "./wood-floor/floor-framing-play";
import { ROOF_FRAMING_PLAY_VALUES } from "./wood-roof/roof-framing-play";
import { LATERAL_PLAY_VALUES } from "./lateral/lateral-play";
import { GRAPHICS_PROFILE_POINT, GRAPHIC_STYLE_PRESET_POINT } from "@permitzip/bim-kernel";
import { STRUCTURAL_GRAPHIC_STYLES, STRUCTURAL_GRAPHICS_PROFILE } from "./graphics-profile";
import { SLAB_TAG_FIELD_RESOLVER } from "./slab-types";
import { FOUNDATION_TAG_FIELD_RESOLVER } from "./foundation-types";
import {
  BLOCK_DEPENDENCY_POINT,
  CALC_POINT,
  CLASS_PLAN_GRAPHICS_POINT,
  CLASS_POINT,
  CLASS_SOLIDS_POINT,
  COMMAND_POINT,
  COMPONENT_FORM_POINT,
  DERIVED_ZONE_RULE_POINT,
  ELEMENT_KIND_POINT,
  LIBRARY_ROWS_POINT,
  LINKED_PLAN_DISPLAY_POINT,
  LINKED_REFERENCE_POINT,
  LINT_RULE_POINT,
  IFC_RELATION_POINT,
  MATERIAL_POINT,
  NETWORK_ADAPTER_POINT,
  PACK_READ_POINT,
  PLAY_VALUES_POINT,
  PARAMETER_SET_POINT,
  SECTION_PARAMETER_POINT,
  SURFACE_FACE_POINT,
  SERVICE_POINT,
  SPACE_USE_POINT,
  SPACE_USE_RATE_POINT,
  SPACE_USE_RATE_VALUE_POINT,
  SYMBOL_POINT,
  ZONE_PURPOSE_POINT,
  contribute,
  definePack,
  FIELD_PROVIDER_POINT,
  FIELD_RESOLVER_POINT,
  VIEW_GRAPHICS_POINT,
  TAG_STYLE_PRESET_POINT,
  ELEMENT_COMPLETION_POINT,
  type RuleDef,
} from "@permitzip/bim-pack/runtime";
import { DELETE_PAD_CALC_COMMAND, PAD_CALC_RECORD_ROW, SAVE_PAD_CALC_COMMAND } from "./pad-calc-record";
import { CATALOG_ENTRY_POINT, MEASURE_RULE_POINT, PART_BEHAVIOR_POINT, PART_TYPE_POINT, PART_VISUAL_POINT, elementsOfKind } from "@permitzip/bim-kernel";
import { STRUCTURAL_MANIFEST } from "@permitzip/bim-kernel/packs";
import { CALC_SHEET_POINT } from "@permitzip/bim-kernel/calc-sheets";
import { ANCHOR_ASSEMBLY_BODY, ANCHOR_ASSEMBLY_PLAN_GRAPHICS } from "./anchorage-views";
import { ANCHOR_ASSEMBLY_MEASURE_RULE, ANCHOR_FIELD_PROVIDER, ANCHOR_SCHEDULE_TEMPLATES } from "./anchorage-fields";
import { anchorGeometryRule, anchorReviewRule } from "./anchorage-lint";
import { wallFramingInputsRule, wallFramingReviewRule } from "./wood-framing/wall-framing-checks";
import { WALL_FRAMING_BODY, WALL_FRAMING_PLAN_GRAPHICS } from "./wood-framing/wall-framing-views";
import { floorFramingClashRule, floorFramingInputsRule, floorFramingReviewRule } from "./wood-floor/floor-framing-checks";
import { FLOOR_FRAMING_BODY, FLOOR_FRAMING_PLAN_GRAPHICS } from "./wood-floor/floor-framing-views";
import { roofFramingClashRule, roofFramingInputsRule, roofFramingReviewRule } from "./wood-roof/roof-framing-checks";
import { ROOF_FRAMING_BODY, ROOF_FRAMING_PLAN_GRAPHICS } from "./wood-roof/roof-framing-views";
import { ROOF_FRAMING_BLOCK_DEPENDENCY, ROOF_FRAMING_SHEET } from "./wood-roof/roof-framing-sheet";
import { RAFTER_TIES_CALC } from "./wood-roof/rafter-ties";
import { WOOD_ROOF_MEMBER_CALC } from "./wood-design/roof-member-design";
import { gravityTransferClashRule, gravityTransferPathRule, gravityTransferReviewRule } from "./gravity-transfer/transfer-checks";
import { GRAVITY_TRANSFER_PLAN_GRAPHICS } from "./gravity-transfer/transfer-views";
import { GRAVITY_TRANSFER_BLOCK_DEPENDENCY, GRAVITY_TRANSFER_SHEET } from "./gravity-transfer/transfer-sheet";
import { connectorCheckRule, connectorReviewRule } from "./connectors/connector-lint";
import { MEMBER_CATALOG_BLOCK_DEPENDENCY, MEMBER_CATALOG_PLAN_GRAPHICS, MEMBER_CATALOG_SHEET, memberCatalogReviewRule } from "./wood-products/member-catalog-views";
import { CONNECTOR_BLOCK_DEPENDENCY, CONNECTOR_SHEET } from "./connectors/connector-sheet";
import { CONNECTOR_CATALOG_BLOCK_DEPENDENCY, CONNECTOR_CATALOG_SHEET, CONNECTOR_COMPARISON_BLOCK_DEPENDENCY, CONNECTOR_COMPARISON_SHEET } from "./connectors/catalog-sheet";
import { CONNECTOR_BODY, CONNECTOR_CATALOG_PLAN_GRAPHICS, CONNECTOR_PLAN_GRAPHICS, CONNECTOR_PLAY_VALUES } from "./connectors/connector-views";
import { framingCutLimitsRule, framingCutReviewRule } from "./framing-cuts/framing-cuts-lint";
import { FRAMING_CUTS_BLOCK_DEPENDENCY, FRAMING_CUTS_SHEET } from "./framing-cuts/framing-cuts-sheet";
import { WOOD_ORDER_BLOCK_DEPENDENCY, WOOD_ORDER_SHEET } from "./wood-order/wood-order-sheet";
import { WOOD_HOUSE_STATUS_BLOCK_DEPENDENCY, WOOD_HOUSE_STATUS_SHEET, WOOD_TAKEOFF_BLOCK_DEPENDENCY, WOOD_TAKEOFF_SHEET } from "./wood-house/house-sheets";
import { wallBracingInputsRule, wallBracingLengthRule } from "./wall-bracing/wall-bracing-lint";
import { WALL_BRACING_BLOCK_DEPENDENCY, WALL_BRACING_BODY, WALL_BRACING_PLAN_GRAPHICS, WALL_BRACING_SHEET } from "./wall-bracing/wall-bracing-views";
import { fireBlockingInputsRule, fireBlockingReviewRule, fireBlockingServicesRule } from "./fire-blocking/fire-blocking-lint";
import { FIRE_BLOCKING_BLOCK_DEPENDENCY, FIRE_BLOCKING_BODY, FIRE_BLOCKING_PLAN_GRAPHICS, FIRE_BLOCKING_PLAY_VALUES, FIRE_BLOCKING_SHEET } from "./fire-blocking/fire-blocking-views";
import { LUMBER_ORDER_BLOCK_DEPENDENCY, LUMBER_ORDER_PLAN_GRAPHICS, LUMBER_ORDER_SHEET, lumberOrderRule } from "./lumber-order/lumber-order-views";
import { WOOD_PANELS_BLOCK_DEPENDENCY, WOOD_PANELS_BODY, WOOD_PANELS_PLAN_GRAPHICS, WOOD_PANELS_SHEET, woodPanelsRule } from "./wood-panels/panel-views";
import { WOOD_FABRICATION_BLOCK_DEPENDENCY, WOOD_FABRICATION_BODY, WOOD_FABRICATION_PLAN_GRAPHICS, WOOD_FABRICATION_SHEET, WOOD_SCHEDULES_BLOCK_DEPENDENCY, WOOD_SCHEDULES_SHEET, woodFabricationRule } from "./wood-fabrication/fabrication-views";
import { WOOD_CUT_SECTION_CALC, WOOD_FASTENER_GROUP_CALC, WOOD_MEMBER_SPLICE_CALC, WOOD_SLOPED_MEMBER_CALC, WOOD_TRUSS_ANALYSIS_CALC, WOOD_TRUSS_FABRICATION_CALC } from "./wood-engineering";
import { WOOD_ENGINEERING_BLOCK_DEPENDENCY, WOOD_ENGINEERING_BODY, WOOD_ENGINEERING_SHEET, woodEngineeringRule } from "./wood-engineering/engineering-views";
import { WOOD_PURCHASE_BLOCK_DEPENDENCY, WOOD_PURCHASE_SHEET, woodPurchaseRule } from "./wood-purchase/purchase-views";
import { CFS_MEMBER_CALC, CFS_PRESCRIPTIVE_CALC, CFS_SELECT_CALC, CFS_STRAP_WALL_CALC } from "./cfs/cfs-calcs";
import { CFS_SYSTEM_CALCS } from "./cfs/cfs-system-calcs";
import { cfsDeckClashRule, cfsDeckInputsRule, cfsDeckReviewRule } from "./cfs/cfs-deck-lint";
import { CFS_DECK_BLOCK_DEPENDENCY, CFS_DECK_BODIES, CFS_DECK_PLAN_GRAPHICS, CFS_DECK_PLAY_VALUES, CFS_DECK_SHEET } from "./cfs/cfs-deck-views";
import { cfsWallInputsRule, cfsWallClashRule, cfsWallReviewRule } from "./cfs/cfs-wall-lint";
import { CFS_OPTIONS_BLOCK_DEPENDENCY, CFS_OPTIONS_SHEET } from "./cfs/cfs-options-sheet";
import { CFS_BUILDING_BLOCK_DEPENDENCY, CFS_BUILDING_SHEET } from "./cfs/cfs-building-sheet";
import { cfsWallPathLoadsRule } from "./cfs/cfs-path-lint";
import { CFS_SECTION_CALC, CFS_SECTION_SHEET } from "./cfs/cfs-section-calc";
import { CFS_SHEAR_WALL_SHEET, CFS_STRAP_WALL_SHEET } from "./cfs/cfs-strap-wall-sheet";
import { CFS_WALL_BLOCK_DEPENDENCY, CFS_WALL_BODY, CFS_WALL_PLAN_GRAPHICS, CFS_WALL_PLAY_VALUES, CFS_WALL_SHEET } from "./cfs/cfs-wall-views";
import { MASONRY_CALCS } from "./masonry/masonry-calcs";
import { roofUpliftPathRule, roofUpliftReviewRule } from "./roof-uplift/roof-uplift-lint";
import { ROOF_UPLIFT_BLOCK_DEPENDENCY, ROOF_UPLIFT_CHECKS_SHEET, ROOF_UPLIFT_PLAN_GRAPHICS, ROOF_UPLIFT_SHEET } from "./roof-uplift/roof-uplift-views";
import { foundationDepthReviewRule, foundationDepthShortRule } from "./foundation-depth/foundation-depth-lint";
import { FOUNDATION_DEPTH_BLOCK_DEPENDENCY, FOUNDATION_DEPTH_BODY, FOUNDATION_DEPTH_PLAN_GRAPHICS, FOUNDATION_DEPTH_PLAY_VALUES, FOUNDATION_DEPTH_SHEET } from "./foundation-depth/foundation-depth-views";
import { foundationCheckStaleRule, foundationMovedRule } from "./foundation-layout/foundation-lint";
import { masonryWallInputsRule, masonryWallReviewRule } from "./masonry/masonry-wall-lint";
import { MASONRY_WALL_BLOCK_DEPENDENCY, MASONRY_WALL_BODY, MASONRY_WALL_PLAN_GRAPHICS, MASONRY_WALL_PLAY_VALUES, MASONRY_WALL_SHEET } from "./masonry/masonry-wall-views";
import { MASONRY_LINTEL_FIELD_PROVIDER, MASONRY_LINTEL_FIELD_RESOLVER, MASONRY_LINTEL_TAG_PRESETS } from "./masonry/masonry-lintels";
import { lateralClashRule, lateralPathRule, lateralReviewRule } from "./lateral/lateral-checks";
import { LATERAL_SYSTEM_BODY, LATERAL_SYSTEM_PLAN_GRAPHICS } from "./lateral/lateral-views";
import { LATERAL_BLOCK_DEPENDENCY, LATERAL_SHEET } from "./lateral/lateral-sheet";
import { DELETE_WOOD_DESIGN_COMMAND, SAVE_WOOD_DESIGN_COMMAND, WOOD_DESIGN_RECORD_ROW } from "./wood-design/design-record";
import { WOOD_HEADER_DESIGN_CALC, WOOD_STUD_CALC } from "./wood-design/wood-design-calc";
import { WOOD_FLOOR_MEMBER_CALC } from "./wood-design/floor-member-design";
import { woodDesignReviewRule } from "./wood-design/wood-design-checks";
import { WOOD_DESIGN_BLOCK_DEPENDENCY, WOOD_DESIGN_SHEET } from "./wood-design/wood-design-sheet";
import { FLOOR_FRAMING_BLOCK_DEPENDENCY, FLOOR_FRAMING_SHEET } from "./wood-floor/floor-framing-sheet";
import { STRUCTURAL_BODIES, pileLengthMm } from "./bodies";
import { METAL_DECK_BODY, METAL_DECK_PLAY_VALUES } from "./metal-deck-body";
import { STRUCTURAL_COMPONENT_FORMS, STRUCTURAL_DETAIL_SYMBOLS } from "./detail-components";
import { STRUCTURAL_PLAN_SYMBOLS, STRUCTURAL_PLAN_SYMBOL_FORMS } from "./plan-symbols";
import { ARM_BEHAVIOR } from "./arm-behavior";
import { ARM_STRESS_CALC } from "./arm-calc";
import { SIMPLE_BEAM_CALC } from "./calc";
import { W_BEAM_STRENGTH_CALC, W_BEAM_STRENGTH_MODEL_CALC } from "./w-beam-strength";
import { W_BEAM_DESIGN_CALC } from "./w-beam-design";
import { SET_W_BEAM_SECTION_COMMAND_DEF } from "./w-beam-sizing";
import { GRAVITY_LOAD_PATH_CALC } from "./gravity-load-path-calc";
import { readFootingOutline, readFootingSteps } from "./footing-outline";
import { readFootingButts } from "./footing-butt";
import { footingButt } from "./bodies";
import { FOOTING_BLOCK_DEPENDENCY, SPREAD_FOOTING_SHEET } from "./footing-sheet";
import { PAD_ASSEMBLY_SHEET } from "./pad-assembly-sheet";
import { RC_COLUMN_CALC } from "./rc-column";
import { SPREAD_FOOTING_CALC } from "./spread-footing";
import { PAD_ASSEMBLY_CALC } from "./pad-assembly";
import { WALL_FOOTING_CALC } from "./wall-footing";
import { WOOD_BEAM_CALC } from "./wood-beam-calc";
import { STRUCTURAL_PART_VISUALS, STRUCTURAL_VISUAL_PART_TYPES } from "./visual-assets";
import { WOOD_ANCHORAGE_CALC } from "./wood-anchorage";
import { WOOD_BEARING_CALC, WOOD_CONNECTED_MEMBER_CALC, WOOD_CONNECTION_CALC } from "./wood-connection";
import { WOOD_BEAM_COLUMN_CALC, WOOD_MEMBER_CALC } from "./wood-member";
import { BEAM_TYPE_BLOCK_DEPENDENCY, WOOD_BEAM_SHEET } from "./wood-beam-sheet";
import { GRAVITY_LOAD_SERVICE, STRUCT_CLASSES, STRUCT_PARAMETER_SET } from "./catalog";
import { STRUCTURAL_CLASSES } from "./classes";
import { COLUMN_HEAD_CONTACT_COMMAND, COLUMN_HEAD_CONTACT_ROW } from "./column-head-contact";
import { COLUMN_HEAD_CONTACT_RULE } from "./column-head-check";
import { CFS_DECK_FIELD_PROVIDER } from "./cfs/cfs-deck-fields";
import { STRUCTURAL_FIELD_PROVIDER } from "./fields";
import { STRUCTURAL_TAG_FIELD_RESOLVER } from "./tag-fields";
import { STRUCTURAL_ANNOTATION_VIEW_GRAPHICS } from "./annotation-view-graphics";
import { STRUCTURAL_TAG_PRESETS } from "./tag-styles";
import { FOUNDATION_COMPLETION_ROW } from "./foundation-autotype";
import { STRUCTURAL_PLAN_GRAPHICS } from "./graphics";
import { STRUCT_LIBRARY_ROWS } from "./library-rows";
import { PRESTRESSED_MEMBER_CALC } from "./prestressed-calc";
import { SEISMIC_BASE_SHEAR_CALC } from "./seismic-elf";
import { SEISMIC_BASE_SHEAR_SHEET } from "./seismic-elf-sheet";
import { SEISMIC_VERTICAL_DISTRIBUTION_CALC } from "./seismic-vertical";
import { SEISMIC_VERTICAL_DISTRIBUTION_SHEET } from "./seismic-vertical-sheet";
import { SEISMIC_DRIFT_CALC } from "./seismic-drift";
import { SEISMIC_DRIFT_SHEET } from "./seismic-drift-sheet";
import { WIND_MWFRS_CALC } from "./wind-mwfrs";
import { WIND_MWFRS_SHEET } from "./wind-mwfrs-sheet";
import { DIAPHRAGM_SHEAR_CALC } from "./diaphragm-shear";
import { DIAPHRAGM_SHEAR_SHEET } from "./diaphragm-shear-sheet";
import { SHEAR_WALL_UNIT_SHEAR_CALC } from "./shear-wall-unit-shear";
import { SHEAR_WALL_UNIT_SHEAR_SHEET } from "./shear-wall-unit-shear-sheet";
import { GEO_BEARING_CAPACITY_CALC } from "./geo-bearing-capacity";
import { GEO_CONSOLIDATION_SETTLEMENT_CALC } from "./geo-consolidation-settlement";
import { GEO_IMMEDIATE_SETTLEMENT_CALC } from "./geo-immediate-settlement";
import { GEO_BEARING_CAPACITY_SHEET, GEO_CONSOLIDATION_SETTLEMENT_SHEET, GEO_IMMEDIATE_SETTLEMENT_SHEET } from "./geo-calcs-sheet";
import { MODELED_SHEAR_WALL_CALC } from "./modeled-shear-wall";
import { MODELED_SHEAR_WALL_SHEET } from "./modeled-shear-wall-sheet";
import { RC_BEAM_CALC } from "./rc-beam";
import { RC_BEAM_SHEET } from "./rc-beam-sheet";
import { NDS_TIMBER_COLUMN_CALC } from "./nds-timber-column";
import { NDS_TIMBER_COLUMN_SHEET } from "./nds-timber-column-sheet";
import { RC_BEAM_TORSION_CALC } from "./rc-beam-torsion";
import { RC_BEAM_TORSION_SHEET } from "./rc-beam-torsion-sheet";
import { PRESTRESSED_MEMBER_SHEET } from "./prestressed-sheet";
import { STRUCTURAL_LINKED_PLAN_DISPLAY } from "./linked-plan-display";
import { STRUCTURAL_LINKED_REFERENCE } from "./linked-reference";
import { BEAM_SECTION_UNRESOLVED_RULE_ID, BEAM_SECTION_UNRESOLVED_RULE_VERSION, beamSectionUnresolved, COLUMN_ON_BEAM_RULE_ID, COLUMN_ON_BEAM_RULE_VERSION, COLUMN_ON_BEAM_SEVERITY, FOOTING_UNSUPPORTED_RULE_ID, FOOTING_UNSUPPORTED_RULE_VERSION, runColumnOnBeam, runFootingUnsupported } from "./lint";
import { LIVE_LOAD_RATE_TARGET, STRUCT_RATE_VALUES, STRUCT_SPACE_USES } from "./live-loads";
import { LOAD_PATH_ADAPTER, needsPhaseOrganization } from "./load-path";
import { EXPORT_TARGET_POINT } from "@permitzip/bim-kernel/formats";
import { SHEAR_PLATE_FABRICATION_EXPORT_TARGET } from "./fabrication";
import { STRUCTURAL_READS } from "./reads";
import { BEARING_LENGTH_RULE_ID, beamEndUnsupportedRule, beamTypeReadIssue, bearingLengthRule, memberClashRule, steelConnectivityRule } from "./member-checks";
import { STRUCTURAL_MEASURE_RULES } from "./measure";
import { STRUCTURAL_MATERIALS } from "./materials";
import { WOOD_TRUSS_IFC_RELATIONS } from "./wood-truss-part";
import { STRUCTURAL_SCHEDULE_TEMPLATES } from "./schedules";
import { STRUCT_SECTION_PARAMETER } from "./section-parameter";
import { TRIBUTARY_PURPOSE, TRIBUTARY_RULE } from "./tributary-zone";
import { STRUCTURAL_CATALOG_ENTRY_ROWS } from "./catalog/entry-rows";
import { STRUCTURAL_LOAD_CRITERIA_READ } from "./load-criteria-read";
import { beamServiceabilityRule, STRUCTURAL_SERVICEABILITY_READ } from "./serviceability";
import { FOOTING_SURFACE_FACE_ROW, stemWallSupportRule } from "./stem-wall-rules";
import { footingStepRule } from "./footing-step-rule";

export const STRUCT_PACK_ID = STRUCTURAL_MANIFEST.id;
export const STRUCT_PACK_VERSION = STRUCTURAL_MANIFEST.version;

const PILE_LENGTH_RULE: RuleDef = {
  id: "struct.pile_length_required",
  version: 1,
  pack: STRUCT_PACK_ID,
  severity: "error",
  title: "Pile with no valid length",
  scope: "element",
  kinds: ["component"],
  reads: ["element_type"],
  run(ctx, el) {
    if (el.kind !== "component" || (el.category !== "pile" && el.classId !== "struct.pile")) return;
    if (pileLengthMm(ctx.model.elements, el) !== null) return;
    ctx.emit({
      rule: "struct.pile_length_required",
      severity: "error",
      elementIds: [el.id],
      at: { level: ctx.levelNameOf(el), x_ft: el.position.x / 304.8, y_ft: el.position.y / 304.8, z_ft: 0 },
      message: "Set a positive length on this pile or its type. The pile is excluded from takeoff and blocks IFC export.",
    });
  },
};

const FOOTING_OUTLINE_RULE: RuleDef = {
  id: "struct.footing_outline_invalid",
  version: 1,
  pack: STRUCT_PACK_ID,
  severity: "error",
  title: "Footing with an outline that can't be used",
  scope: "element",
  kinds: ["component"],
  reads: [],
  run(ctx, el) {
    if (el.kind !== "component" || (el.category !== "footing" && !el.classId?.startsWith("struct.footing") && el.classId !== "struct.pile_cap")) return;
    const stated = readFootingOutline(el.values);
    const steps = readFootingSteps(el.values);
    const problem = stated.kind === "invalid" ? stated.reason : steps.kind === "invalid" ? steps.reason : null;
    if (problem === null) return;
    ctx.emit({
      rule: "struct.footing_outline_invalid",
      severity: "error",
      elementIds: [el.id],
      at: { level: ctx.levelNameOf(el), x_ft: el.position.x / 304.8, y_ft: el.position.y / 304.8, z_ft: 0 },
      message: `The footing outline or steps can't be used: ${problem}. The footing has no body, area or volume until it is fixed.`.slice(0, 220),
    });
  },
};

/** A strip footing's link to a pad (`struct.footing_butts_to`) that is no longer usable: the pad is left out of the strip's geometry and the strip is drawn and counted without it. */
const FOOTING_BUTT_INACTIVE_RULE: RuleDef = {
  id: "struct.footing_butt_inactive",
  version: 1,
  pack: STRUCT_PACK_ID,
  severity: "warning",
  title: "Strip footing whose link to a pad no longer applies",
  scope: "element",
  kinds: ["component"],
  // A pad deleted, lifted, stepped or reshaped changes the answer for a strip nowhere near the edit.
  reads: ["component", "level"],
  run(ctx, el) {
    if (el.kind !== "component" || el.category !== "footing") return;
    const stated = readFootingButts(el.values);
    if (stated.kind === "none") return;
    const at = { level: ctx.levelNameOf(el), x_ft: el.position.x / 304.8, y_ft: el.position.y / 304.8, z_ft: 0 };
    if (stated.kind === "invalid") {
      ctx.emit({ rule: "struct.footing_butt_inactive", severity: "warning", elementIds: [el.id], at, message: `The strip's butt-to list can't be used: ${stated.reason}. It is drawn and counted whole.`.slice(0, 220) });
      return;
    }
    const butt = footingButt(ctx.model.elements, el);
    const label = (id: string) => { const e = ctx.model.elements[id as keyof typeof ctx.model.elements]; const m = e && "values" in e ? (e.values as Record<string, unknown> | undefined)?.mark : undefined; return typeof m === "string" && m ? m : id; };
    const reasons = butt ? butt.inactive.map((i) => `${label(i.id)}: ${i.reason}`) : [`it can't be worked out (no outline, thickness or level for the strip)`];
    if (butt && butt.active.length === 0 && reasons.length === 0) reasons.push("the pads no longer overlap the strip");
    if (reasons.length === 0) return;
    ctx.emit({ rule: "struct.footing_butt_inactive", severity: "warning", elementIds: [el.id, ...stated.butts.pads.filter((id) => ctx.model.elements[id as keyof typeof ctx.model.elements])], at, message: `Left out of the strip's concrete — ${reasons.join("; ")}.`.slice(0, 220) });
  },
};

/** A script that brought columns without what is under them would get an answer from part of the model. */
const columnSupportsReadIssue = (rule: string): RuleDef["partialModelReadIssue"] => (model, scope) => {
  const missing: string[] = (["component", "column", "beam", "level"] as const).filter((k) => !scope.holdsAll(k));
  const supportKinds = ["beam", "column", "component"] as const;
  if (!scope.holdsAll("element_type") && supportKinds.some((k) => elementsOfKind(model.elements, k).some((el) => el.typeId !== undefined))) {
    missing.push("element_type");
  }
  const needsPartType = supportKinds.some((k) =>
    elementsOfKind(model.elements, k).some((el) => {
      if (el.typeId === undefined) return false;
      const t = model.elements[el.typeId];
      return t?.kind === "part_type" || (t === undefined && scope.holdsAll("element_type"));
    }),
  );
  if (!scope.holdsAll("part_type") && needsPartType) {
    missing.push("part_type");
  }
  if (!scope.holdsAll("organization") && needsPhaseOrganization(model.elements, supportKinds)) {
    missing.push("organization");
  }
  return missing.length ? `To run ${rule}, include ${missing.join(", ")} in reads.kinds or set reads.all to true.` : null;
};

export const FOOTING_UNSUPPORTED_RULE: RuleDef = {
  id: FOOTING_UNSUPPORTED_RULE_ID,
  version: FOOTING_UNSUPPORTED_RULE_VERSION,
  pack: STRUCT_PACK_ID,
  severity: "error",
  title: "Column with no footing, column or beam below it",
  scope: "element",
  kinds: ["column"],
  // A footing or level removed or moved changes this rule's answer for a column nowhere near the edit.
  // Beams are left out: a post stands on its beam, so an edit's scope, which covers the beam before and after, holds
  // the post. Naming them would rerun every column on each beam edit, past the 50 ms check on a large frame.
  reads: ["component", "column", "level", "element_type", "part_type", "organization"],
  limits: `A column standing on a beam is reported by ${COLUMN_ON_BEAM_RULE_ID}, not here: run both to see transfer-beam seats as well as columns with nothing below them.`,
  partialModelReadIssue: columnSupportsReadIssue(FOOTING_UNSUPPORTED_RULE_ID),
  run: runFootingUnsupported,
};

/** A column standing on a beam: a warning under its own id so transfer seats are reviewed separately from missing supports (#1513). */
export const COLUMN_ON_BEAM_RULE: RuleDef = {
  id: COLUMN_ON_BEAM_RULE_ID,
  version: COLUMN_ON_BEAM_RULE_VERSION,
  pack: STRUCT_PACK_ID,
  severity: COLUMN_ON_BEAM_SEVERITY,
  title: "Column standing on a beam: review the transfer beam, bracing and bearing seat",
  scope: "element",
  kinds: ["column"],
  // As for FOOTING_UNSUPPORTED_RULE, beams left out included.
  reads: ["component", "column", "level", "element_type", "part_type", "organization"],
  limits: `Position only: it does not say the beam is strong enough. The gravity load path transfers counted loads into a single supporting beam with resolved dimensions (using the default 1 in. seat gap and 1/2 in. clash tolerance) and withholds transfer when multiple measured beams cross at the seat (noting and ignoring unmeasured beams without stated dimensions). This rule's positional check follows ${BEARING_LENGTH_RULE_ID}'s seat_gap_in and the check's clash tolerance.`,
  partialModelReadIssue: columnSupportsReadIssue(COLUMN_ON_BEAM_RULE_ID),
  run: runColumnOnBeam,
};

const sectionTypeReadIssue = beamTypeReadIssue(BEAM_SECTION_UNRESOLVED_RULE_ID);

export const BEAM_SECTION_UNRESOLVED_RULE: RuleDef = {
  id: BEAM_SECTION_UNRESOLVED_RULE_ID,
  version: BEAM_SECTION_UNRESOLVED_RULE_VERSION,
  pack: STRUCT_PACK_ID,
  severity: "warning",
  title: "Beam section isn't in the steel catalogue",
  scope: "element",
  kinds: ["beam"],
  coordinationGroup: "structure",
  reads: ["element_type", "level"],
  partialReadIssue(model, subject, scope) {
    if (subject.kind !== "beam" || subject.classId !== "struct.beam_steel") return null;
    const typeIssue = sectionTypeReadIssue(model, subject, scope);
    if (typeIssue) return typeIssue;
    const levelId = subject.placement?.levelId;
    if (levelId && !model.elements[levelId] && !scope.holdsAll("level")) {
      return `To run ${BEAM_SECTION_UNRESOLVED_RULE_ID}, include the beam level "${levelId}" in reads.ids or set reads.levels to true.`;
    }
    return null;
  },
  run(ctx, el) {
    const f = beamSectionUnresolved(ctx.model, el);
    if (f) ctx.emit({ rule: f.rule, severity: f.severity, elementIds: f.elementIds, at: f.at, message: f.message, ...(f.fix ? { fix: f.fix } : {}) });
  },
};

/** Structure against structure: members overlapping away from a joint (#1226). */
export const MEMBER_CLASH_RULE: RuleDef = memberClashRule(STRUCT_PACK_ID);
/** Each beam end's seat against its minimum bearing, and an end short of its column (#1226). */
export const BEARING_LENGTH_RULE: RuleDef = bearingLengthRule(STRUCT_PACK_ID);
/** A beam end bearing on nothing: a warning under its own id, since it may be a cantilever (#1226). */
export const BEAM_END_UNSUPPORTED_RULE: RuleDef = beamEndUnsupportedRule(STRUCT_PACK_ID);

/** A concrete wall whose footing is gone, wrong or no longer under it (warning). */
export const STEM_WALL_SUPPORT_RULE: RuleDef = stemWallSupportRule(STRUCT_PACK_ID);
/** A change in a continuous footing's top that departs from the typical footing step: drop, run, riser offset or course (warning). */
export const FOOTING_STEP_RULE: RuleDef = footingStepRule(STRUCT_PACK_ID);
/** A steel beam end against its support on analytical centerlines, not as a seat. */
export const STEEL_CONNECTIVITY_RULE: RuleDef = steelConnectivityRule(STRUCT_PACK_ID);

/** Base plate and anchor rod assemblies: geometry that cannot be built (errors). */
export const ANCHOR_GEOMETRY_RULE: RuleDef = anchorGeometryRule(STRUCT_PACK_ID);
/** The same assemblies' reviewable states, such as a plate wider than its pedestal (warnings, under their own id). */
export const ANCHOR_REVIEW_RULE: RuleDef = anchorReviewRule(STRUCT_PACK_ID);

/** Wood wall framing that cannot be framed from what is stated (errors). */
export const WALL_FRAMING_INPUTS_RULE: RuleDef = wallFramingInputsRule(STRUCT_PACK_ID);
/** Wood wall framing to review: incomplete or out-of-date framing (warnings, under their own id). */
export const WALL_FRAMING_REVIEW_RULE: RuleDef = wallFramingReviewRule(STRUCT_PACK_ID);
/** Stored wood header and stud designs to review: stale, failing, or not applied to the framing. */
export const WOOD_DESIGN_REVIEW_RULE: RuleDef = woodDesignReviewRule(STRUCT_PACK_ID);
export const FLOOR_FRAMING_INPUTS_RULE: RuleDef = floorFramingInputsRule(STRUCT_PACK_ID);
export const FLOOR_FRAMING_REVIEW_RULE: RuleDef = floorFramingReviewRule(STRUCT_PACK_ID);
export const FLOOR_FRAMING_CLASH_RULE: RuleDef = floorFramingClashRule(STRUCT_PACK_ID);
export const ROOF_FRAMING_INPUTS_RULE: RuleDef = roofFramingInputsRule(STRUCT_PACK_ID);
export const ROOF_FRAMING_REVIEW_RULE: RuleDef = roofFramingReviewRule(STRUCT_PACK_ID);
export const ROOF_FRAMING_CLASH_RULE: RuleDef = roofFramingClashRule(STRUCT_PACK_ID);
export const GRAVITY_TRANSFER_PATH_RULE: RuleDef = gravityTransferPathRule(STRUCT_PACK_ID);
export const GRAVITY_TRANSFER_REVIEW_RULE: RuleDef = gravityTransferReviewRule(STRUCT_PACK_ID);
export const GRAVITY_TRANSFER_CLASH_RULE: RuleDef = gravityTransferClashRule(STRUCT_PACK_ID);
export const LATERAL_PATH_RULE: RuleDef = lateralPathRule(STRUCT_PACK_ID);
export const LATERAL_REVIEW_RULE: RuleDef = lateralReviewRule(STRUCT_PACK_ID);
export const LATERAL_CLASH_RULE: RuleDef = lateralClashRule(STRUCT_PACK_ID);
export const MEMBER_CATALOG_REVIEW_RULE: RuleDef = memberCatalogReviewRule(STRUCT_PACK_ID);
export const CONNECTOR_CHECK_RULE: RuleDef = connectorCheckRule(STRUCT_PACK_ID);
export const CONNECTOR_REVIEW_RULE: RuleDef = connectorReviewRule(STRUCT_PACK_ID);
export const FIRE_BLOCKING_INPUTS_RULE: RuleDef = fireBlockingInputsRule(STRUCT_PACK_ID);
export const FIRE_BLOCKING_REVIEW_RULE: RuleDef = fireBlockingReviewRule(STRUCT_PACK_ID);
export const FIRE_BLOCKING_SERVICES_RULE: RuleDef = fireBlockingServicesRule(STRUCT_PACK_ID);
export const FRAMING_CUT_LIMITS_RULE: RuleDef = framingCutLimitsRule(STRUCT_PACK_ID);
export const CFS_WALL_INPUTS_RULE: RuleDef = cfsWallInputsRule(STRUCT_PACK_ID);
export const FRAMING_CUT_REVIEW_RULE: RuleDef = framingCutReviewRule(STRUCT_PACK_ID);
export const CFS_WALL_REVIEW_RULE: RuleDef = cfsWallReviewRule(STRUCT_PACK_ID);
export const WALL_BRACING_INPUTS_RULE: RuleDef = wallBracingInputsRule(STRUCT_PACK_ID);
/** A pipe, duct, part, beam or column through a steel wall's framing. */
export const WALL_BRACING_LENGTH_RULE: RuleDef = wallBracingLengthRule(STRUCT_PACK_ID);
export const LUMBER_ORDER_RULE: RuleDef = lumberOrderRule(STRUCT_PACK_ID);
export const WOOD_PANELS_RULE: RuleDef = woodPanelsRule(STRUCT_PACK_ID);
export const WOOD_PURCHASE_RULE: RuleDef = woodPurchaseRule(STRUCT_PACK_ID);
export const WOOD_FABRICATION_RULE: RuleDef = woodFabricationRule(STRUCT_PACK_ID);
export const WOOD_ENGINEERING_RULE: RuleDef = woodEngineeringRule(STRUCT_PACK_ID);
export const CFS_WALL_CLASH_RULE: RuleDef = cfsWallClashRule(STRUCT_PACK_ID);
export const CFS_WALL_PATH_LOADS_RULE: RuleDef = cfsWallPathLoadsRule(STRUCT_PACK_ID);
export const CFS_DECK_RULES: readonly RuleDef[] = [cfsDeckInputsRule(STRUCT_PACK_ID), cfsDeckReviewRule(STRUCT_PACK_ID), cfsDeckClashRule(STRUCT_PACK_ID)];
export const MASONRY_WALL_INPUTS_RULE: RuleDef = masonryWallInputsRule(STRUCT_PACK_ID);
export const MASONRY_WALL_REVIEW_RULE: RuleDef = masonryWallReviewRule(STRUCT_PACK_ID);
export const FOUNDATION_MOVED_RULE: RuleDef = foundationMovedRule(STRUCT_PACK_ID);
export const FOUNDATION_DEPTH_SHORT_RULE: RuleDef = foundationDepthShortRule(STRUCT_PACK_ID);
export const FOUNDATION_DEPTH_REVIEW_RULE: RuleDef = foundationDepthReviewRule(STRUCT_PACK_ID);
export const ROOF_UPLIFT_PATH_RULE: RuleDef = roofUpliftPathRule(STRUCT_PACK_ID);
export const ROOF_UPLIFT_REVIEW_RULE: RuleDef = roofUpliftReviewRule(STRUCT_PACK_ID);
export const FOUNDATION_CHECK_STALE_RULE: RuleDef = foundationCheckStaleRule(STRUCT_PACK_ID);
export const BEAM_SERVICEABILITY_RULE: RuleDef = beamServiceabilityRule(STRUCT_PACK_ID);

/**
 * The Structural add-on, first-party since round 14: installed in every host
 * and on in every model (it was a Preview add-on a model switched on). Its
 * classes start with the four the kernel used to carry (`struct.grid`,
 * `struct.column`, `struct.beam`, `struct.footing`), then its own.
 */
export const STRUCTURAL_PACK = definePack(STRUCTURAL_MANIFEST, [
  contribute(CLASS_POINT, [...STRUCTURAL_CLASSES, ...STRUCT_CLASSES]),
  contribute(CATALOG_ENTRY_POINT, STRUCTURAL_CATALOG_ENTRY_ROWS),
  contribute(PACK_READ_POINT, [STRUCTURAL_LOAD_CRITERIA_READ, STRUCTURAL_SERVICEABILITY_READ]),
  contribute(FIELD_PROVIDER_POINT, [{ id: "struct.members", provider: STRUCTURAL_FIELD_PROVIDER, rank: 10 }, { id: "struct.anchorage", provider: ANCHOR_FIELD_PROVIDER, rank: 20 }, { id: "struct.masonry_lintels", provider: MASONRY_LINTEL_FIELD_PROVIDER, rank: 30 }, { id: "struct.cfs_deck", provider: CFS_DECK_FIELD_PROVIDER, rank: 31 }]),
  contribute(FIELD_RESOLVER_POINT, [STRUCTURAL_TAG_FIELD_RESOLVER, SLAB_TAG_FIELD_RESOLVER, FOUNDATION_TAG_FIELD_RESOLVER, MASONRY_LINTEL_FIELD_RESOLVER]),
  contribute(VIEW_GRAPHICS_POINT, [STRUCTURAL_ANNOTATION_VIEW_GRAPHICS]),
  contribute(GRAPHICS_PROFILE_POINT, [STRUCTURAL_GRAPHICS_PROFILE]),
  contribute(GRAPHIC_STYLE_PRESET_POINT, STRUCTURAL_GRAPHIC_STYLES),
  contribute(TAG_STYLE_PRESET_POINT, [...STRUCTURAL_TAG_PRESETS, ...MASONRY_LINTEL_TAG_PRESETS]),
  contribute(ELEMENT_COMPLETION_POINT, [FOUNDATION_COMPLETION_ROW]),
  contribute(PARAMETER_SET_POINT, [STRUCT_PARAMETER_SET]),
  contribute(SERVICE_POINT, [GRAVITY_LOAD_SERVICE]),
  contribute(NETWORK_ADAPTER_POINT, [LOAD_PATH_ADAPTER]),
  contribute(DERIVED_ZONE_RULE_POINT, [TRIBUTARY_RULE]),
  contribute(ZONE_PURPOSE_POINT, [TRIBUTARY_PURPOSE]),
  contribute(SPACE_USE_RATE_POINT, [LIVE_LOAD_RATE_TARGET]),
  contribute(SPACE_USE_POINT, STRUCT_SPACE_USES),
  contribute(SPACE_USE_RATE_VALUE_POINT, STRUCT_RATE_VALUES),
  contribute(ELEMENT_KIND_POINT, [COLUMN_HEAD_CONTACT_ROW, PAD_CALC_RECORD_ROW, WOOD_DESIGN_RECORD_ROW]),
  contribute(COMMAND_POINT, [COLUMN_HEAD_CONTACT_COMMAND, SET_W_BEAM_SECTION_COMMAND_DEF, SAVE_PAD_CALC_COMMAND, DELETE_PAD_CALC_COMMAND, SAVE_WOOD_DESIGN_COMMAND, DELETE_WOOD_DESIGN_COMMAND]),
  contribute(SECTION_PARAMETER_POINT, [STRUCT_SECTION_PARAMETER]),
  contribute(SURFACE_FACE_POINT, [FOOTING_SURFACE_FACE_ROW]),
  contribute(LINT_RULE_POINT, [STEM_WALL_SUPPORT_RULE, FOOTING_STEP_RULE, FOOTING_UNSUPPORTED_RULE, MEMBER_CLASH_RULE, BEARING_LENGTH_RULE, BEAM_END_UNSUPPORTED_RULE, STEEL_CONNECTIVITY_RULE, COLUMN_ON_BEAM_RULE, COLUMN_HEAD_CONTACT_RULE, PILE_LENGTH_RULE, ANCHOR_GEOMETRY_RULE, ANCHOR_REVIEW_RULE, WALL_FRAMING_INPUTS_RULE, WALL_FRAMING_REVIEW_RULE, WOOD_DESIGN_REVIEW_RULE, MEMBER_CATALOG_REVIEW_RULE, FLOOR_FRAMING_INPUTS_RULE, FLOOR_FRAMING_REVIEW_RULE, FLOOR_FRAMING_CLASH_RULE, ROOF_FRAMING_INPUTS_RULE, ROOF_FRAMING_REVIEW_RULE, ROOF_FRAMING_CLASH_RULE, GRAVITY_TRANSFER_PATH_RULE, GRAVITY_TRANSFER_REVIEW_RULE, GRAVITY_TRANSFER_CLASH_RULE, LATERAL_PATH_RULE, LATERAL_REVIEW_RULE, LATERAL_CLASH_RULE, CONNECTOR_CHECK_RULE, CONNECTOR_REVIEW_RULE, FIRE_BLOCKING_INPUTS_RULE, FIRE_BLOCKING_REVIEW_RULE, FIRE_BLOCKING_SERVICES_RULE, WALL_BRACING_INPUTS_RULE, WALL_BRACING_LENGTH_RULE, LUMBER_ORDER_RULE, WOOD_PANELS_RULE, WOOD_PURCHASE_RULE, WOOD_FABRICATION_RULE, WOOD_ENGINEERING_RULE, FRAMING_CUT_LIMITS_RULE, FRAMING_CUT_REVIEW_RULE, CFS_WALL_INPUTS_RULE, CFS_WALL_REVIEW_RULE, CFS_WALL_CLASH_RULE, CFS_WALL_PATH_LOADS_RULE, ...CFS_DECK_RULES, MASONRY_WALL_INPUTS_RULE, MASONRY_WALL_REVIEW_RULE, FOUNDATION_MOVED_RULE, FOUNDATION_DEPTH_SHORT_RULE, FOUNDATION_DEPTH_REVIEW_RULE, FOUNDATION_CHECK_STALE_RULE, ROOF_UPLIFT_PATH_RULE, ROOF_UPLIFT_REVIEW_RULE, FOOTING_OUTLINE_RULE, FOOTING_BUTT_INACTIVE_RULE, BEAM_SECTION_UNRESOLVED_RULE, BEAM_SERVICEABILITY_RULE]),
  contribute(CALC_POINT, [SIMPLE_BEAM_CALC, W_BEAM_STRENGTH_CALC, W_BEAM_STRENGTH_MODEL_CALC, W_BEAM_DESIGN_CALC, GRAVITY_LOAD_PATH_CALC, PRESTRESSED_MEMBER_CALC, SPREAD_FOOTING_CALC, WALL_FOOTING_CALC, RC_COLUMN_CALC, PAD_ASSEMBLY_CALC, WOOD_BEAM_CALC, WOOD_HEADER_DESIGN_CALC, WOOD_STUD_CALC, WOOD_FLOOR_MEMBER_CALC, WOOD_ROOF_MEMBER_CALC, WOOD_CONNECTION_CALC, WOOD_CONNECTED_MEMBER_CALC, WOOD_ANCHORAGE_CALC, WOOD_BEARING_CALC, WOOD_MEMBER_CALC, WOOD_BEAM_COLUMN_CALC, RAFTER_TIES_CALC, WOOD_CUT_SECTION_CALC, WOOD_SLOPED_MEMBER_CALC, WOOD_FASTENER_GROUP_CALC, WOOD_MEMBER_SPLICE_CALC, WOOD_TRUSS_ANALYSIS_CALC, WOOD_TRUSS_FABRICATION_CALC, CFS_SECTION_CALC, CFS_MEMBER_CALC, CFS_SELECT_CALC, CFS_STRAP_WALL_CALC, CFS_PRESCRIPTIVE_CALC, ...CFS_SYSTEM_CALCS, ...MASONRY_CALCS, ARM_STRESS_CALC, SEISMIC_BASE_SHEAR_CALC, SEISMIC_VERTICAL_DISTRIBUTION_CALC, SEISMIC_DRIFT_CALC, GEO_BEARING_CAPACITY_CALC, GEO_CONSOLIDATION_SETTLEMENT_CALC, GEO_IMMEDIATE_SETTLEMENT_CALC, WIND_MWFRS_CALC, DIAPHRAGM_SHEAR_CALC, SHEAR_WALL_UNIT_SHEAR_CALC, MODELED_SHEAR_WALL_CALC, RC_BEAM_CALC, NDS_TIMBER_COLUMN_CALC, RC_BEAM_TORSION_CALC]),
  contribute(CALC_SHEET_POINT, [PRESTRESSED_MEMBER_SHEET, SPREAD_FOOTING_SHEET, PAD_ASSEMBLY_SHEET, WOOD_BEAM_SHEET, WOOD_DESIGN_SHEET, MEMBER_CATALOG_SHEET, FLOOR_FRAMING_SHEET, ROOF_FRAMING_SHEET, GRAVITY_TRANSFER_SHEET, LATERAL_SHEET, CONNECTOR_SHEET, CONNECTOR_CATALOG_SHEET, CONNECTOR_COMPARISON_SHEET, FIRE_BLOCKING_SHEET, WALL_BRACING_SHEET, WOOD_ORDER_SHEET, WOOD_HOUSE_STATUS_SHEET, WOOD_TAKEOFF_SHEET, LUMBER_ORDER_SHEET, WOOD_PANELS_SHEET, WOOD_PURCHASE_SHEET, WOOD_FABRICATION_SHEET, WOOD_SCHEDULES_SHEET, WOOD_ENGINEERING_SHEET, FRAMING_CUTS_SHEET, CFS_WALL_SHEET, CFS_SECTION_SHEET, CFS_STRAP_WALL_SHEET, CFS_SHEAR_WALL_SHEET, MASONRY_WALL_SHEET, CFS_DECK_SHEET, CFS_OPTIONS_SHEET, CFS_BUILDING_SHEET, FOUNDATION_DEPTH_SHEET, ROOF_UPLIFT_SHEET, ROOF_UPLIFT_CHECKS_SHEET, SEISMIC_BASE_SHEAR_SHEET, SEISMIC_VERTICAL_DISTRIBUTION_SHEET, SEISMIC_DRIFT_SHEET, GEO_BEARING_CAPACITY_SHEET, GEO_CONSOLIDATION_SETTLEMENT_SHEET, GEO_IMMEDIATE_SETTLEMENT_SHEET, WIND_MWFRS_SHEET, DIAPHRAGM_SHEAR_SHEET, SHEAR_WALL_UNIT_SHEAR_SHEET, MODELED_SHEAR_WALL_SHEET, RC_BEAM_SHEET, NDS_TIMBER_COLUMN_SHEET, RC_BEAM_TORSION_SHEET]),
  contribute(PART_BEHAVIOR_POINT, [ARM_BEHAVIOR]),
  // Structural pieces as parts to place, and how each is drawn in detail in 3D. Their asset cards are registered with the first-party catalog, which makes no mesh until one is shown.
  contribute(PART_TYPE_POINT, STRUCTURAL_VISUAL_PART_TYPES),
  contribute(PART_VISUAL_POINT, STRUCTURAL_PART_VISUALS),
  // Template-specific readers must register before the general readers for the same subject.
  contribute(BLOCK_DEPENDENCY_POINT, [WOOD_HOUSE_STATUS_BLOCK_DEPENDENCY, WOOD_TAKEOFF_BLOCK_DEPENDENCY, FOOTING_BLOCK_DEPENDENCY, BEAM_TYPE_BLOCK_DEPENDENCY, WOOD_DESIGN_BLOCK_DEPENDENCY, MEMBER_CATALOG_BLOCK_DEPENDENCY, FLOOR_FRAMING_BLOCK_DEPENDENCY, ROOF_FRAMING_BLOCK_DEPENDENCY, GRAVITY_TRANSFER_BLOCK_DEPENDENCY, LATERAL_BLOCK_DEPENDENCY, CONNECTOR_COMPARISON_BLOCK_DEPENDENCY, CONNECTOR_BLOCK_DEPENDENCY, CONNECTOR_CATALOG_BLOCK_DEPENDENCY, FIRE_BLOCKING_BLOCK_DEPENDENCY, WALL_BRACING_BLOCK_DEPENDENCY, WOOD_ORDER_BLOCK_DEPENDENCY, LUMBER_ORDER_BLOCK_DEPENDENCY, WOOD_PANELS_BLOCK_DEPENDENCY, WOOD_PURCHASE_BLOCK_DEPENDENCY, FRAMING_CUTS_BLOCK_DEPENDENCY, WOOD_FABRICATION_BLOCK_DEPENDENCY, WOOD_SCHEDULES_BLOCK_DEPENDENCY, WOOD_ENGINEERING_BLOCK_DEPENDENCY, CFS_WALL_BLOCK_DEPENDENCY, MASONRY_WALL_BLOCK_DEPENDENCY, CFS_DECK_BLOCK_DEPENDENCY, CFS_OPTIONS_BLOCK_DEPENDENCY, CFS_BUILDING_BLOCK_DEPENDENCY, FOUNDATION_DEPTH_BLOCK_DEPENDENCY, ROOF_UPLIFT_BLOCK_DEPENDENCY]),
  contribute(LIBRARY_ROWS_POINT, [...STRUCT_LIBRARY_ROWS, ...STRUCTURAL_SCHEDULE_TEMPLATES, ...ANCHOR_SCHEDULE_TEMPLATES]),
  contribute(CLASS_PLAN_GRAPHICS_POINT, [...STRUCTURAL_PLAN_GRAPHICS, ANCHOR_ASSEMBLY_PLAN_GRAPHICS, WALL_FRAMING_PLAN_GRAPHICS, FLOOR_FRAMING_PLAN_GRAPHICS, ROOF_FRAMING_PLAN_GRAPHICS, GRAVITY_TRANSFER_PLAN_GRAPHICS, LATERAL_SYSTEM_PLAN_GRAPHICS, CONNECTOR_PLAN_GRAPHICS, CONNECTOR_CATALOG_PLAN_GRAPHICS, MEMBER_CATALOG_PLAN_GRAPHICS, FIRE_BLOCKING_PLAN_GRAPHICS, WALL_BRACING_PLAN_GRAPHICS, LUMBER_ORDER_PLAN_GRAPHICS, WOOD_PANELS_PLAN_GRAPHICS, WOOD_FABRICATION_PLAN_GRAPHICS, CFS_WALL_PLAN_GRAPHICS, MASONRY_WALL_PLAN_GRAPHICS, ...CFS_DECK_PLAN_GRAPHICS, FOUNDATION_DEPTH_PLAN_GRAPHICS, ROOF_UPLIFT_PLAN_GRAPHICS]),
  contribute(PLAY_VALUES_POINT, [STRUCTURAL_PLAY_VALUES, METAL_DECK_PLAY_VALUES, FLOOR_FRAMING_PLAY_VALUES, ROOF_FRAMING_PLAY_VALUES, LATERAL_PLAY_VALUES, CONNECTOR_PLAY_VALUES, FIRE_BLOCKING_PLAY_VALUES, CFS_WALL_PLAY_VALUES, MASONRY_WALL_PLAY_VALUES, ...CFS_DECK_PLAY_VALUES, FOUNDATION_DEPTH_PLAY_VALUES]),
  contribute(CLASS_SOLIDS_POINT, [...STRUCTURAL_BODIES, METAL_DECK_BODY, ANCHOR_ASSEMBLY_BODY, WALL_FRAMING_BODY, FLOOR_FRAMING_BODY, ROOF_FRAMING_BODY, LATERAL_SYSTEM_BODY, CONNECTOR_BODY, FIRE_BLOCKING_BODY, WALL_BRACING_BODY, WOOD_PANELS_BODY, WOOD_FABRICATION_BODY, WOOD_ENGINEERING_BODY, CFS_WALL_BODY, MASONRY_WALL_BODY, ...CFS_DECK_BODIES, FOUNDATION_DEPTH_BODY]),
  contribute(LINKED_PLAN_DISPLAY_POINT, STRUCTURAL_LINKED_PLAN_DISPLAY),
  contribute(LINKED_REFERENCE_POINT, STRUCTURAL_LINKED_REFERENCE),
  contribute(PACK_READ_POINT, STRUCTURAL_READS),
  contribute(EXPORT_TARGET_POINT, [SHEAR_PLATE_FABRICATION_EXPORT_TARGET]),
  contribute(MATERIAL_POINT, STRUCTURAL_MATERIALS),
  contribute(IFC_RELATION_POINT, [WOOD_TRUSS_IFC_RELATIONS]),
  contribute(MEASURE_RULE_POINT, [...STRUCTURAL_MEASURE_RULES, ANCHOR_ASSEMBLY_MEASURE_RULE]),
  // Structural and precast detail components (`structural.*`): default forms as symbols, options as parametric forms.
  contribute(SYMBOL_POINT, [...STRUCTURAL_DETAIL_SYMBOLS, ...STRUCTURAL_PLAN_SYMBOLS]),
  contribute(COMPONENT_FORM_POINT, [...STRUCTURAL_COMPONENT_FORMS, ...STRUCTURAL_PLAN_SYMBOL_FORMS]),
]);
