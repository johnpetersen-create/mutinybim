// SPDX-License-Identifier: Apache-2.0
import type { ProvisionSetRow } from "@permitzip/bim-pack/runtime";
import { IRC_2021_PROVISION_SET_ID, RESIDENTIAL_CALC, RESIDENTIAL_CODE_VOCABULARY_ID, RESIDENTIAL_LINT, RESIDENTIAL_VERIFY_NOTICE } from "../ids";

/** Every default limit, stated once: the thresholds and the provision set both read this list. */
export const IRC_2021_PARAMETERS = [
  { name: "egress_min_area_ft2", label: "Minimum emergency escape net clear opening area", value: 5.7, unit: "ft2", section: "R310.2.1" },
  { name: "egress_min_area_grade_ft2", label: "Minimum grade-floor emergency escape net clear area", value: 5.0, unit: "ft2", section: "R310.2.1 exception" },
  { name: "egress_min_width_in", label: "Minimum emergency escape clear width", value: 20, unit: "in", section: "R310.2.2" },
  { name: "egress_min_height_in", label: "Minimum emergency escape clear height", value: 24, unit: "in", section: "R310.2.2" },
  { name: "egress_max_sill_in", label: "Maximum emergency escape sill height above floor", value: 44, unit: "in", section: "R310.2.3" },
  { name: "safety_glazing_door_arc_in", label: "Horizontal distance from door arc requiring safety glazing", value: 24, unit: "in", section: "R308.4.2" },
  { name: "safety_glazing_large_area_ft2", label: "Single pane area above which low glazing requires safety glazing", value: 9, unit: "ft2", section: "R308.4.3" },
  { name: "safety_glazing_low_edge_in", label: "Bottom-edge height below which large glazing requires safety glazing", value: 18, unit: "in", section: "R308.4.3" },
  { name: "safety_glazing_top_edge_in", label: "Top-edge height above which large low glazing requires safety glazing", value: 36, unit: "in", section: "R308.4.3" },
  { name: "safety_glazing_wet_height_in", label: "Height above wet-zone standing surface requiring safety glazing", value: 60, unit: "in", section: "R308.4.5" },
  { name: "habitable_min_light_pct", label: "Minimum habitable room natural light glazing as % of floor area", value: 8, unit: "%", section: "R303.1" },
  { name: "habitable_min_vent_pct", label: "Minimum habitable room openable ventilation area as % of floor area", value: 4, unit: "%", section: "R303.1" },
  { name: "deck_default_live_load_psf", label: "Default residential deck live load", value: 40, unit: "psf", section: "R507.1" },
  { name: "deck_default_dead_load_psf", label: "Default residential deck dead load", value: 10, unit: "psf", section: "R507.9.1.3" },
  { name: "deck_footing_round_in", label: "Minimum round footing diameter", value: 8, unit: "in", section: "R507.3.1" },
  { name: "deck_footing_square_in", label: "Minimum square footing side", value: 7, unit: "in", section: "R507.3.1" },
  { name: "deck_footing_depth_in", label: "Minimum footing depth below undisturbed soil", value: 12, unit: "in", section: "R507.3.2" },
  { name: "separation_wall_in", label: "Unrated wall distance", value: 60, unit: "in", section: "Table R302.1(1)" },
  { name: "separation_sprinklered_in", label: "Sprinklered dwelling unrated wall distance", value: 36, unit: "in", section: "Table R302.1(2)" },
  { name: "separation_opening_in", label: "Minimum opening distance", value: 36, unit: "in", section: "R302.1" },
  { name: "separation_area_pct", label: "Maximum opening percentage in limited band", value: 25, unit: "%", section: "Table R302.1(1)" },
  { name: "guard_level_in", label: "Guard height above walking surface", value: 36, unit: "in", section: "R312.1.2" },
  { name: "guard_stair_in", label: "Guard height above stair nosings", value: 34, unit: "in", section: "R312.1.2" },
  { name: "guard_handrail_max_in", label: "Maximum height for guard serving as handrail", value: 38, unit: "in", section: "R312.1.2" },
  { name: "stair_glass_height_in", label: "Glass height above adjacent walking surface", value: 36, unit: "in", section: "R308.4.6–7" },
  { name: "stair_glass_offset_in", label: "Horizontal distance to stair or ramp", value: 36, unit: "in", section: "R308.4.6" },
  { name: "stair_glass_arc_in", label: "Horizontal radius at bottom nosing", value: 60, unit: "in", section: "R308.4.7" },
  { name: "deck_min_ledger_depth_in", label: "Minimum nominal 2x8 deck ledger actual depth", value: 7.25, unit: "in", section: "R507.9.1" },
] as const;

export type IrcParameterName = (typeof IRC_2021_PARAMETERS)[number]["name"];

/** The limits are applied in code, so the set names what applies each provision and holds no formula of its own. */
const appliedBy = (id: string, label: string, short: string, section: string, by: string) => ({
  id,
  label,
  short,
  section,
  cases: [{ then: "unknown" as const, reason: `Checked by ${by}.` }],
});

/**
 * Default IRC 2021 residential screening thresholds expressed as a provision
 * set on `PROVISION_SET_POINT`. Numbers only, wording is our own. Override any
 * parameter through an amended provision set (`base: "irc_2021_residential"`)
 * that names its `jurisdiction`, for example a state residential code
 * amendment such as ORSC. `resolveResidentialThresholds` picks the set for the
 * project's recorded code and place.
 */
export const IRC_2021_PROVISION_SET: ProvisionSetRow["set"] = {
  schema: 1,
  id: IRC_2021_PROVISION_SET_ID,
  label: "IRC 2021 Residential Screening",
  version: "1",
  instrument: "IRC",
  edition: "2021",
  source: RESIDENTIAL_VERIFY_NOTICE,
  tables: [],
  facts: [],
  derived: [],
  exceptions: [],
  overall: [],
  parameters: [...IRC_2021_PARAMETERS],
  provisions: [
    appliedBy("egress_opening", "Sleeping room emergency escape and rescue opening", "Egress window", "R310.2", RESIDENTIAL_LINT.egressWindow),
    appliedBy("safety_glazing", "Safety glazing in hazardous residential locations", "Safety glazing", "R308.4", RESIDENTIAL_LINT.safetyGlazing),
    appliedBy("habitable_light_vent", "Habitable space natural light and ventilation", "Light & vent", "R303.1", RESIDENTIAL_LINT.habitableGlazing),
    appliedBy("deck_ledger_prescriptive", "Wood deck ledger attachment screening", "Deck ledger", "R507.9.1", RESIDENTIAL_CALC.deckLedgerPrescriptive),
  ],
  not_checked: [
    "Unstated site snow loads, coastal wind zones and deck lateral connections (R507.9.2).",
    "Glazing at stairs, ramps and bottom landings (R308.4.6–7) without declared exposure and measured distances. Verify rail and guard exceptions separately.",
    "Window well dimensions, ladder/step requirements, and grade-level exterior clearance beyond the opening itself.",
  ],
};

export const RESIDENTIAL_PROVISION_SETS: readonly ProvisionSetRow[] = [
  { vocabulary: RESIDENTIAL_CODE_VOCABULARY_ID, set: IRC_2021_PROVISION_SET },
];
