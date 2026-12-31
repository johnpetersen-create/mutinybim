// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type ModelState, type PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { RESIDENTIAL_PACK_ID } from "../ids";

export const PROJECT_STARTERS_READ_ID = "residential.project_starters" as const;
export const MODELING_SCOPE_ADVISOR_CALC_ID = "residential.modeling_scope_advisor" as const;

export const PROJECT_TYPES = [
  "house",
  "adu",
  "garage_shop",
  "addition",
  "whole_house_remodel",
  "garage_conversion",
  "kitchen_remodel",
  "bath_remodel",
  "deck_porch",
  "window_door_remodel",
  "exterior_envelope",
] as const;

export type ResidentialProjectType = (typeof PROJECT_TYPES)[number];

export type StarterRuleKind = "length" | "number" | "text";
export type StarterRuleSource = "firm" | "code" | "rule_of_thumb";

export interface StarterRuleEntry {
  readonly id: string;
  readonly label: string;
  readonly kind: StarterRuleKind;
  readonly value: number | string;
  readonly unit: string;
  readonly source: StarterRuleSource;
  readonly cite?: string;
}

export interface ProjectStarter {
  readonly projectType: ResidentialProjectType;
  readonly label: string;
  readonly description: string;
  readonly activeSlices: readonly string[];
  readonly recommendedSheets: readonly string[];
  readonly rules: readonly StarterRuleEntry[];
}

export type ModelingScopeRecommendation =
  | "full_bim_model"
  | "targeted_bim_model"
  | "schedule_and_checklist_only";

export interface ModelingScopeAdvisorResult {
  readonly recommendation: ModelingScopeRecommendation;
  readonly active_slices: readonly string[];
  readonly schedule_checks: readonly string[];
  readonly rationale: string;
}

const VERIFY_NOTE = "Default screening value; verify local amendments before permit work.";

export const PROJECT_STARTERS: readonly ProjectStarter[] = [
  {
    projectType: "house",
    label: "New single-family house",
    description: "Ground-up detached dwelling with full envelope, roofing, foundation, interiors, and code checks.",
    activeSlices: ["envelope", "decks", "interiors", "roofing-foundation", "energy-remodel", "irc-checks"],
    recommendedSheets: ["A000 Cover", "A100 Site Plan", "A101 Floor Plan", "A102 Roof Plan", "A201 Elevations", "S101 Foundation Plan", "A501 Sections & Details", "A601 Window & Door Schedules"],
    rules: [
      { id: "lap_exposure", label: "Default lap siding exposure", kind: "length", value: 7, unit: "in", source: "rule_of_thumb" },
      { id: "egress_min_area", label: "Minimum sleeping room egress clear area", kind: "number", value: 5.7, unit: "ft2", source: "code", cite: "IRC 2021 R310.2.1" },
      { id: "sill_anchor_max_spacing", label: "Max sill anchor bolt spacing o.c.", kind: "length", value: 72, unit: "in", source: "code", cite: "IRC 2021 R403.1.6" },
      { id: "crawl_vent_ratio", label: "Unlined crawlspace vent ratio", kind: "text", value: "1:150", unit: "ratio", source: "code", cite: "IRC 2021 R408.1" },
      { id: "drywall_waste_pct", label: "Default drywall waste allowance", kind: "number", value: 10, unit: "%", source: "firm" },
    ],
  },
  {
    projectType: "adu",
    label: "Accessory dwelling unit (ADU)",
    description: "Detached or attached secondary dwelling unit with full residential envelope, utilities, and egress checks.",
    activeSlices: ["envelope", "interiors", "roofing-foundation", "energy-remodel", "irc-checks"],
    recommendedSheets: ["A000 Cover", "A100 Site & Setbacks", "A101 Floor Plan", "A102 Roof Plan", "A201 Elevations", "S101 Foundation Plan", "A601 Schedules & Energy Notes"],
    rules: [
      { id: "property_line_fsd", label: "Exterior wall fire separation threshold", kind: "length", value: 60, unit: "in", source: "code", cite: "IRC 2021 R302.1" },
      { id: "egress_min_area", label: "Minimum sleeping room egress clear area", kind: "number", value: 5.7, unit: "ft2", source: "code", cite: "IRC 2021 R310.2.1" },
      { id: "habitable_light_pct", label: "Minimum habitable glazing area of floor", kind: "number", value: 8, unit: "%", source: "code", cite: "IRC 2021 R303.1" },
      { id: "lvp_waste_pct", label: "Default hard-surface flooring waste", kind: "number", value: 8, unit: "%", source: "firm" },
    ],
  },
  {
    projectType: "garage_shop",
    label: "Garage or detached shop",
    description: "Utility building with slab-on-grade flatwork, tall walls, portal-bracing screening, and roofing package.",
    activeSlices: ["envelope", "roofing-foundation", "energy-remodel", "irc-checks"],
    recommendedSheets: ["A000 Cover", "A100 Site Plan", "A101 Floor Plan", "A102 Roof Plan", "A201 Elevations", "S101 Slab & Anchor Plan", "A501 Tall-Wall & Portal Details"],
    rules: [
      { id: "tall_wall_height_threshold", label: "Tall-wall stud screening height", kind: "length", value: 120, unit: "in", source: "rule_of_thumb" },
      { id: "portal_bracing_note", label: "Narrow-pier garage front bracing", kind: "text", value: "Screen braced wall lines / portal frame piers per structural pack", unit: "note", source: "firm" },
      { id: "slab_control_joint_spacing", label: "Flatwork control joint spacing", kind: "length", value: 96, unit: "in", source: "rule_of_thumb" },
      { id: "garage_separation_gypsum", label: "Attached garage-to-dwelling gypsum", kind: "length", value: 0.5, unit: "in", source: "code", cite: "IRC 2021 R302.6" },
      { id: "sill_anchor_max_spacing", label: "Max sill anchor bolt spacing o.c.", kind: "length", value: 72, unit: "in", source: "code", cite: "IRC 2021 R403.1.6" },
    ],
  },
  {
    projectType: "addition",
    label: "Residential addition",
    description: "Phased expansion tied into an existing structure with demo, tie-in, shoring, and thermal screening.",
    activeSlices: ["phase-existing", "energy-remodel", "envelope", "roofing-foundation", "interiors", "irc-checks"],
    recommendedSheets: ["A000 Cover", "A100 Site Plan", "D101 Existing & Demo Plan", "A101 Proposed Floor Plan", "A102 Roof Tie-In Plan", "A201 Elevations", "S101 Foundation Tie-In", "A501 Tie-In Details"],
    rules: [
      { id: "debris_bulking_factor", label: "Loose demolition debris bulking factor", kind: "number", value: 1.3, unit: "ratio", source: "rule_of_thumb" },
      { id: "lead_rrp_cutoff_year", label: "Lead RRP screening cutoff year", kind: "number", value: 1978, unit: "year", source: "code", cite: "EPA 40 CFR 745" },
      { id: "shoring_header_policy", label: "Later-phase opening in bearing wall", kind: "text", value: "Require temporary shoring and header check", unit: "policy", source: "firm" },
      { id: "roof_ice_water_courses", label: "Eave ice-and-water membrane courses", kind: "number", value: 1, unit: "ea", source: "firm" },
    ],
  },
  {
    projectType: "whole_house_remodel",
    label: "Whole-house remodel",
    description: "Full phased renovation combining demolition, structural cut-ins, envelope refresh, and interior finishes.",
    activeSlices: ["phase-existing", "energy-remodel", "envelope", "roofing-foundation", "interiors", "irc-checks"],
    recommendedSheets: ["A000 Cover", "D101 Existing & Demolition", "A101 Proposed Floor Plan", "A102 Reflected Ceiling & Finish Plan", "A201 Exterior Elevations", "A501 Cut-In & Tie-In Details", "A601 Finish & Opening Schedules"],
    rules: [
      { id: "lead_rrp_cutoff_year", label: "Lead RRP screening cutoff year", kind: "number", value: 1978, unit: "year", source: "code", cite: "EPA 40 CFR 745" },
      { id: "asbestos_cutoff_year", label: "Pre-demolition asbestos survey year", kind: "number", value: 1990, unit: "year", source: "firm" },
      { id: "debris_bulking_factor", label: "Loose demolition debris bulking factor", kind: "number", value: 1.3, unit: "ratio", source: "rule_of_thumb" },
      { id: "drywall_waste_pct", label: "Default drywall waste allowance", kind: "number", value: 10, unit: "%", source: "firm" },
      { id: "paint_coats_finish", label: "Default finish paint coats", kind: "number", value: 2, unit: "ea", source: "firm" },
    ],
  },
  {
    projectType: "garage_conversion",
    label: "Garage conversion",
    description: "Change of occupancy from accessory garage to conditioned habitable space with egress and thermal upgrades.",
    activeSlices: ["phase-existing", "energy-remodel", "interiors", "envelope", "irc-checks"],
    recommendedSheets: ["A000 Cover", "D101 Existing Garage & Demo", "A101 Converted Floor Plan", "A201 Elevations (Infill)", "A501 Slab Insulation & Envelope Details", "A601 Egress & Energy Schedules"],
    rules: [
      { id: "egress_min_area", label: "Minimum sleeping room egress clear area", kind: "number", value: 5.7, unit: "ft2", source: "code", cite: "IRC 2021 R310.2.1" },
      { id: "habitable_light_pct", label: "Minimum habitable glazing area of floor", kind: "number", value: 8, unit: "%", source: "code", cite: "IRC 2021 R303.1" },
      { id: "slab_edge_check", label: "Habitable floor vapor/thermal upgrade", kind: "text", value: "Screen slab-edge insulation and moisture retarder before finish flooring", unit: "policy", source: "firm" },
      { id: "lead_rrp_cutoff_year", label: "Lead RRP screening cutoff year", kind: "number", value: 1978, unit: "year", source: "code", cite: "EPA 40 CFR 745" },
    ],
  },
  {
    projectType: "kitchen_remodel",
    label: "Kitchen remodel",
    description: "Interior casework, island/aisle clearance, flooring deduction, hardware, drywall, and paint scope.",
    activeSlices: ["phase-existing", "interiors", "energy-remodel", "irc-checks"],
    recommendedSheets: ["A000 Cover", "D101 Existing & Demo", "A101 Kitchen Plan & Clearances", "A301 Cabinet Elevations", "A601 Hardware & Appliance Schedule"],
    rules: [
      { id: "kitchen_work_aisle", label: "Single-cook work aisle target", kind: "length", value: 42, unit: "in", source: "rule_of_thumb" },
      { id: "deduct_casework_flooring", label: "Flooring deduction policy", kind: "text", value: "Deduct base, island, tall pantry footprints; keep uppers and freestanding appliances excluded", unit: "policy", source: "firm" },
      { id: "paint_coverage", label: "Interior paint coverage screening", kind: "number", value: 350, unit: "ft2/gal", source: "rule_of_thumb" },
      { id: "lead_rrp_cutoff_year", label: "Lead RRP screening cutoff year", kind: "number", value: 1978, unit: "year", source: "code", cite: "EPA 40 CFR 745" },
    ],
  },
  {
    projectType: "bath_remodel",
    label: "Bathroom remodel",
    description: "Wet-area remodel with fixture clearances, tub/shower cement backer, safety glazing, and finish counts.",
    activeSlices: ["phase-existing", "interiors", "energy-remodel", "irc-checks"],
    recommendedSheets: ["A000 Cover", "D101 Existing & Demo", "A101 Bath Plan & Clearances", "A301 Wet-Wall Elevations", "A601 Fixture & Finish Schedule"],
    rules: [
      { id: "wet_wall_backer_height", label: "Tub/shower cement backer height", kind: "length", value: 72, unit: "in", source: "rule_of_thumb" },
      { id: "wet_safety_glazing_height", label: "Safety glazing height above wet surface", kind: "length", value: 60, unit: "in", source: "code", cite: "IRC 2021 R308.4.5" },
      { id: "wc_side_clearance", label: "Minimum WC center-to-side clearance", kind: "length", value: 15, unit: "in", source: "code", cite: "IRC 2021 P2705.1" },
      { id: "bath_paint_coats", label: "Default bath finish paint coats", kind: "number", value: 2, unit: "ea", source: "firm" },
    ],
  },
  {
    projectType: "deck_porch",
    label: "Deck or porch",
    description: "Wood or composite deck, ledger/freestanding beam framing, concrete piers, guards, and exterior stairs.",
    activeSlices: ["decks", "irc-checks"],
    recommendedSheets: ["A000 Cover", "A100 Site Plan", "A101 Deck Framing & Decking Plan", "A501 Ledger, Post & Footing Details", "A502 Guard & Stair Details"],
    rules: [
      { id: "wood_joist_spacing", label: "Default wood deck joist spacing o.c.", kind: "length", value: 16, unit: "in", source: "rule_of_thumb" },
      { id: "composite_stair_stringer_oc", label: "Composite stair stringer spacing o.c.", kind: "length", value: 12, unit: "in", source: "rule_of_thumb" },
      { id: "guard_trigger_height", label: "Deck height triggering guard rail", kind: "length", value: 30, unit: "in", source: "code", cite: "IRC 2021 R312.1.1" },
      { id: "guard_height_min", label: "Minimum residential guard height", kind: "length", value: 36, unit: "in", source: "code", cite: "IRC 2021 R312.1.3" },
      { id: "ledger_flashing", label: "Attached deck ledger flashing", kind: "text", value: "Require corrosion-resistant flashing & drainage plane at band joist", unit: "policy", source: "code", cite: "IRC 2021 R703.4" },
      { id: "footing_bag_yield", label: "80-lb concrete bag yield screening", kind: "number", value: 0.6, unit: "ft3", source: "rule_of_thumb" },
    ],
  },
  {
    projectType: "window_door_remodel",
    label: "Window and door remodel",
    description: "Exterior glazing replacement or rough-opening enlargement focused on flashing, egress, and safety glazing.",
    activeSlices: ["envelope", "irc-checks"],
    recommendedSheets: ["A000 Cover", "A601 Window & Door Schedule", "A501 Flashing & Sill Pan Details", "A201 Elevations (if openings change)"],
    rules: [
      { id: "egress_min_area", label: "Minimum sleeping room egress clear area", kind: "number", value: 5.7, unit: "ft2", source: "code", cite: "IRC 2021 R310.2.1" },
      { id: "egress_min_width", label: "Minimum egress clear width", kind: "length", value: 20, unit: "in", source: "code", cite: "IRC 2021 R310.2.2" },
      { id: "egress_min_height", label: "Minimum egress clear height", kind: "length", value: 24, unit: "in", source: "code", cite: "IRC 2021 R310.2.2" },
      { id: "casing_width", label: "Default exterior casing face width", kind: "length", value: 3.5, unit: "in", source: "rule_of_thumb" },
      { id: "safety_glazing_wet", label: "Safety glazing near wet surfaces", kind: "length", value: 60, unit: "in", source: "code", cite: "IRC 2021 R308.4.5" },
    ],
  },
  {
    projectType: "exterior_envelope",
    label: "Exterior envelope (siding & roofing)",
    description: "Cladding, WRB, exterior trim, flashing, roofing replacement, underlayment, and drip-edge scope.",
    activeSlices: ["envelope", "roofing-foundation"],
    recommendedSheets: ["A000 Cover", "A102 Roof Plan (if re-roof)", "A201 Elevations (if siding changes)", "A501 WRB & Flashing Checklist"],
    rules: [
      { id: "lap_exposure", label: "Default lap siding exposure", kind: "length", value: 7, unit: "in", source: "rule_of_thumb" },
      { id: "wrb_horizontal_lap", label: "WRB horizontal course lap", kind: "length", value: 6, unit: "in", source: "rule_of_thumb" },
      { id: "wrb_vertical_lap", label: "WRB vertical seam lap", kind: "length", value: 6, unit: "in", source: "rule_of_thumb" },
      { id: "drip_edge_lap", label: "Roof drip-edge end lap", kind: "length", value: 3, unit: "in", source: "rule_of_thumb" },
      { id: "roof_waste_pct", label: "Default roofing waste allowance", kind: "number", value: 10, unit: "%", source: "firm" },
    ],
  },
];

export const PROJECT_STARTERS_BY_TYPE: Readonly<Record<ResidentialProjectType, ProjectStarter>> = Object.fromEntries(
  PROJECT_STARTERS.map((s) => [s.projectType, s]),
) as Record<ResidentialProjectType, ProjectStarter>;

const projectStartersInputSchema = z
  .strictObject({
    project_type: z.enum(PROJECT_TYPES).optional(),
  })
  .optional();

export function readProjectStarters(projectType?: ResidentialProjectType): {
  readonly format: "residential.project-starters/v1";
  readonly starter?: ProjectStarter;
  readonly starters: readonly ProjectStarter[];
  readonly notice: string;
} {
  if (projectType !== undefined) {
    const starter = PROJECT_STARTERS_BY_TYPE[projectType];
    return {
      format: "residential.project-starters/v1",
      starter,
      starters: [starter],
      notice: VERIFY_NOTE,
    };
  }
  return {
    format: "residential.project-starters/v1",
    starters: PROJECT_STARTERS,
    notice: VERIFY_NOTE,
  };
}

export const PROJECT_STARTERS_READ: PackReadDef = {
  id: PROJECT_STARTERS_READ_ID,
  label: "Rule-table starters for all 11 residential project types (active slices, sheets & traced defaults)",
  run(_model: ModelState, raw: unknown) {
    const parsed = projectStartersInputSchema.safeParse(raw);
    if (!parsed.success) {
      return { refused: parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") };
    }
    return readProjectStarters(parsed.data?.project_type);
  },
};

export const modelingScopeAdvisorInput = z.strictObject({
  project_type: z.enum(PROJECT_TYPES),
  changes_rough_openings: z.boolean().default(false),
  moves_walls_or_rooflines: z.boolean().default(false),
  needs_permit_drawings: z.boolean().default(false),
  needs_client_3d_options: z.boolean().default(false),
});

export type ModelingScopeAdvisorInput = z.output<typeof modelingScopeAdvisorInput>;

export const MODELING_SCOPE_ADVISOR_EXAMPLE: z.input<typeof modelingScopeAdvisorInput> = {
  project_type: "window_door_remodel",
  changes_rough_openings: false,
  moves_walls_or_rooflines: false,
  needs_permit_drawings: false,
  needs_client_3d_options: false,
};

const FULL_MODEL_TYPES: ReadonlySet<ResidentialProjectType> = new Set([
  "house",
  "adu",
  "garage_shop",
  "addition",
  "whole_house_remodel",
  "garage_conversion",
  "deck_porch",
]);

export function adviseModelingScope(input: ModelingScopeAdvisorInput): ModelingScopeAdvisorResult {
  const starter = PROJECT_STARTERS_BY_TYPE[input.project_type];
  const anyGeometryTrigger =
    input.changes_rough_openings ||
    input.moves_walls_or_rooflines ||
    input.needs_permit_drawings ||
    input.needs_client_3d_options;

  if (FULL_MODEL_TYPES.has(input.project_type)) {
    return {
      recommendation: "full_bim_model",
      active_slices: [...starter.activeSlices],
      schedule_checks:
        input.project_type === "deck_porch"
          ? ["residential.deck_guard_required", "residential.deck_ledger_flashing", "residential.deck_stair_stringers"]
          : ["residential.egress_window", "residential.safety_glazing", "residential.exterior_opening_flashing"],
      rationale: `${starter.label} alters structure, footprint, or primary assemblies and benefits from a full BIM model activating ${starter.activeSlices.join(", ")}.`,
    };
  }

  if (input.project_type === "window_door_remodel") {
    const scheduleChecks = [
      "residential.egress_window",
      "residential.safety_glazing",
      "residential.exterior_opening_flashing",
    ];
    if (!anyGeometryTrigger) {
      return {
        recommendation: "schedule_and_checklist_only",
        active_slices: ["irc-checks", "envelope"],
        schedule_checks: scheduleChecks,
        rationale:
          "Like-for-like window or door swap with unchanged rough openings, walls, rooflines, permit set, and 3D scope: use a schedule and checklist only while still verifying residential.egress_window and residential.safety_glazing on the window schedule.",
      };
    }
    const activeSlices =
      input.changes_rough_openings || input.moves_walls_or_rooflines
        ? ["envelope", "irc-checks", "phase-existing", "energy-remodel"]
        : [...starter.activeSlices];
    return {
      recommendation: "targeted_bim_model",
      active_slices: activeSlices,
      schedule_checks: scheduleChecks,
      rationale:
        "Window/door project modifies rough openings, walls/rooflines, permit drawings, or 3D options: build a targeted BIM model around affected walls and openings, including egress_window, safety_glazing, and header/cut-in checks.",
    };
  }

  if (input.project_type === "exterior_envelope") {
    const scheduleChecks = ["residential.cladding_incomplete", "residential.exterior_opening_flashing"];
    if (!anyGeometryTrigger) {
      return {
        recommendation: "schedule_and_checklist_only",
        active_slices: ["envelope", "roofing-foundation"],
        schedule_checks: scheduleChecks,
        rationale:
          "Like-for-like siding or roofing replacement with no rough-opening, wall/roofline, permit-drawing, or 3D changes: use a material schedule and flashing checklist only.",
      };
    }
    return {
      recommendation: "targeted_bim_model",
      active_slices: [...starter.activeSlices, ...(input.moves_walls_or_rooflines ? ["phase-existing", "energy-remodel"] : [])],
      schedule_checks: scheduleChecks,
      rationale:
        "Exterior envelope project alters openings, walls/rooflines, or requires permit/3D views: model the affected facades or roof planes as a targeted BIM model.",
    };
  }

  // kitchen_remodel / bath_remodel
  const interiorChecks =
    input.project_type === "kitchen_remodel"
      ? ["residential.kitchen_work_aisle"]
      : ["residential.bath_fixture_clearance", "residential.safety_glazing"];
  if (!anyGeometryTrigger) {
    return {
      recommendation: "schedule_and_checklist_only",
      active_slices: ["interiors"],
      schedule_checks: interiorChecks,
      rationale: `Finish-only ${starter.label.toLowerCase()} with no wall, roofline, opening, permit, or 3D changes: use fixture/finish schedules and clearance checklists.`,
    };
  }
  return {
    recommendation: "targeted_bim_model",
    active_slices: [...starter.activeSlices],
    schedule_checks: interiorChecks,
    rationale: `${starter.label} changes walls/rooflines, openings, permit drawings, or 3D options: build a targeted BIM model of the affected rooms, casework, wet walls, and cut-in ties.`,
  };
}

export const MODELING_SCOPE_ADVISOR_CALC = defineCalc({
  id: MODELING_SCOPE_ADVISOR_CALC_ID,
  version: "1.0.0",
  domain: RESIDENTIAL_PACK_ID,
  title: "Residential modeling scope advisor",
  summary:
    "Recommends full_bim_model, targeted_bim_model, or schedule_and_checklist_only from project type and geometry/permit triggers, listing active slices and required schedule checks.",
  codeFamily: null,
  needsModel: false,
  input: modelingScopeAdvisorInput,
  example: MODELING_SCOPE_ADVISOR_EXAMPLE,
  run(raw) {
    const input = modelingScopeAdvisorInput.parse(raw);
    const detail = adviseModelingScope(input);
    const cite = {
      source: "design_criteria" as const,
      code: "MutinyBIM residential workflow",
      edition: "v1",
      clause: input.project_type,
      detail: VERIFY_NOTE,
      text: `Scope recommendation derived from project type (${input.project_type}) and stated geometry/permit flags — ${VERIFY_NOTE}`,
    };
    return {
      values: [
        { key: "recommendation", label: "Recommended modeling scope", value: detail.recommendation, unit: null, cite: [cite] },
        { key: "active_slices", label: "Active residential slices", value: detail.active_slices.join(", "), unit: null, cite: [cite] },
        { key: "schedule_checks", label: "Required schedule checks", value: detail.schedule_checks.join(", "), unit: null, cite: [cite] },
      ],
      steps: [
        {
          label: "Evaluate triggers",
          detail: `project_type=${input.project_type}, changes_rough_openings=${input.changes_rough_openings}, moves_walls_or_rooflines=${input.moves_walls_or_rooflines}, needs_permit_drawings=${input.needs_permit_drawings}, needs_client_3d_options=${input.needs_client_3d_options}.`,
          cite: [cite],
        },
        {
          label: "Recommendation",
          detail: `${detail.recommendation}: ${detail.rationale}`,
          cite: [cite],
        },
      ],
      issues: [],
      detail,
    };
  },
});
