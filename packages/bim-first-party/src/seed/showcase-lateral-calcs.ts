// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { DIAPHRAGM_SHEAR_SHEET_ID, SHEAR_WALL_UNIT_SHEAR_SHEET_ID, WIND_MWFRS_SHEET_ID } from "@permitzip/bim-pack-structural";

/**
 * S-702 & S-703 (#2318): live lateral calculation blocks for ASCE 7-22 Ch. 27
 * Wind MWFRS Directional Pressures (S-702) and Diaphragm Shear + Shear Wall
 * Unit Shear (S-703). Every input is typed on the block with its source; the
 * cases are synthetic and describe no building drawn in this model.
 */

export const WIND_MWFRS_SHEET_EL = "sheet-s702-wind-mwfrs";
export const WIND_MWFRS_BLOCK = "calc-s702-wind-mwfrs";
export const WIND_MWFRS_NOTE = "note-s702-wind-mwfrs";

export const DIAPHRAGM_SHEAR_WALL_SHEET_EL = "sheet-s703-diaphragm-shear-wall";
export const DIAPHRAGM_BLOCK = "calc-s703-diaphragm-shear";
export const SHEAR_WALL_BLOCK = "calc-s703-shear-wall-unit-shear";
export const DIAPHRAGM_SHEAR_WALL_NOTE = "note-s703-diaphragm-shear-wall";

const SITE = "Synthetic site value for the Showcase (use the project's hazard report)";
const TABLE = (where: string) => `${where} (example value)`;

export const SHOWCASE_WIND_SURFACES = [
  { name: "Windward wall", kind: "windward_wall", z_ft: 30, kz: { value: 0.7, source: TABLE("ASCE 7-22 Table 26.10-1, Exp. B at 30 ft") }, cp: { value: 0.8, source: TABLE("ASCE 7-22 Fig. 27.3-1, windward wall") } },
  { name: "Leeward wall", kind: "leeward_wall", cp: { value: -0.5, source: TABLE("ASCE 7-22 Fig. 27.3-1, leeward wall") } },
  { name: "Side wall", kind: "side_wall", cp: { value: -0.7, source: TABLE("ASCE 7-22 Fig. 27.3-1, side wall") } },
  { name: "Roof", kind: "roof", cp: { value: -0.9, source: TABLE("ASCE 7-22 Fig. 27.3-1, flat roof 0 to h/2") } },
] as const;

export const SHOWCASE_WIND_OPTIONS = {
  mark: "Synthetic 30 ft enclosed building",
  v_mph: 115, v_mph_source: SITE,
  kd: 0.85, kd_source: TABLE("ASCE 7-22 Table 26.6-1, Buildings MWFRS"),
  kzt: 1.0, kzt_source: TABLE("ASCE 7-22 26.8.2, flat terrain"),
  ke: 1.0, ke_source: TABLE("ASCE 7-22 Table 26.9-1, sea level"),
  kh: 0.7, kh_source: TABLE("ASCE 7-22 Table 26.10-1, Exp. B at h = 30 ft"),
  g: 0.85, g_source: TABLE("ASCE 7-22 26.11.1, rigid structure"),
  gcpi: 0.18, gcpi_source: TABLE("ASCE 7-22 Table 26.13-1, enclosed"),
  surface_1: JSON.stringify(SHOWCASE_WIND_SURFACES[0]),
  surface_2: JSON.stringify(SHOWCASE_WIND_SURFACES[1]),
  surface_3: JSON.stringify(SHOWCASE_WIND_SURFACES[2]),
  surface_4: JSON.stringify(SHOWCASE_WIND_SURFACES[3]),
} as const;

export const SHOWCASE_DIAPHRAGM_OPTIONS = {
  mark: "Synthetic 60x30 ft roof diaphragm",
  w_plf: 400,
  span_ft: 60,
  depth_ft: 30,
  v_cap_plf: 500, v_cap_plf_source: TABLE("AWC SDPWS Table 4.2A, blocked diaphragm"),
  chord_cap_kip: 10, chord_cap_kip_source: TABLE("Project chord splice calc"),
  load_basis: "ASD",
} as const;

export const SHOWCASE_SHEAR_WALL_SEGMENTS = [
  { id: "SW-1", length_ft: 8, height_ft: 10, dead_load_plf: 500 },
  { id: "SW-2", length_ft: 16, height_ft: 10, dead_load_plf: 500 },
] as const;

export const SHOWCASE_SHEAR_WALL_OPTIONS = {
  mark: "Synthetic Grid Line A",
  story_shear_kip: 12,
  dead_load_factor: 0.6, dead_load_factor_source: TABLE("ASCE 7-22 2.4.1, 0.6D + 0.6W"),
  unit_shear_cap_plf: 600, unit_shear_cap_plf_source: TABLE("AWC SDPWS Table 4.3A, WSP shear wall"),
  hold_down_cap_kip: 5.0, hold_down_cap_kip_source: TABLE("Hold-down catalog allowable tension"),
  load_basis: "ASD",
  segment_1: JSON.stringify(SHOWCASE_SHEAR_WALL_SEGMENTS[0]),
  segment_2: JSON.stringify(SHOWCASE_SHEAR_WALL_SEGMENTS[1]),
} as const;

export function showcaseLateralCalcsSheets(): readonly Command[] {
  return [
    { type: "create_sheet", sheetId: WIND_MWFRS_SHEET_EL, number: "S-702", name: "WIND MWFRS PRESSURES", discipline: "structure", group: "Structural", sortOrder: 379.6, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: WIND_MWFRS_NOTE, ownerId: WIND_MWFRS_SHEET_EL, at: { x: 19, y: 20 }, width: 112, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: WIND MWFRS PRESSURES", bold: true }] },
        { runs: [{ text: "ASCE 7-22 Ch. 26 & Ch. 27 directional procedure velocity pressures qz / qh (Eq. 26.10-1) and net design wind pressures p = Kd [q G Cp - qh (+/-GCpi)] (Eq. 27.3-1) across named surfaces." }] },
        { runs: [{ text: "SYNTHETIC CASE: V, Kd, Kzt, Ke, Kh, G, GCpi and surface Cp values are typed on the block for illustration. They describe no building drawn in this model.", bold: true }] },
        { runs: [{ text: "Nothing is built in. Every site or table coefficient carries its source. Both +GCpi and -GCpi internal pressure cases are printed for every surface. Omit Ke and conservative 1.0 (26.9) is used with a warning." }] },
        { runs: [{ text: "Run it: ctx.calc({ calc: \"struct.asce7_wind_mwfrs_directional\", inputs }) and documents.placeCalcBlock. See the lateral-wind-diaphragm-shearwall example." }] },
      ],
    },
    {
      type: "add_field_block", itemId: WIND_MWFRS_BLOCK, sheetId: WIND_MWFRS_SHEET_EL, at: { x: 138, y: 20 }, textSize: 1.7,
      block: { template: "Wind MWFRS directional pressures (ASCE 7-22 Ch. 27)", title: "WIND MWFRS PRESSURES (SYNTHETIC CASE)", calc: { template: WIND_MWFRS_SHEET_ID, options: { ...SHOWCASE_WIND_OPTIONS } } },
    },

    { type: "create_sheet", sheetId: DIAPHRAGM_SHEAR_WALL_SHEET_EL, number: "S-703", name: "DIAPHRAGM AND SHEAR WALL", discipline: "structure", group: "Structural", sortOrder: 379.7, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: DIAPHRAGM_SHEAR_WALL_NOTE, ownerId: DIAPHRAGM_SHEAR_WALL_SHEET_EL, at: { x: 19, y: 18 }, width: 320, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: DIAPHRAGM SHEAR & SHEAR WALL UNIT SHEAR", bold: true }] },
        { runs: [{ text: "SYNTHETIC CASES: simple-span flexible diaphragm shear/chord statics (struct.diaphragm_shear) and segmented wall-line shear/hold-down tension (struct.shear_wall_unit_shear). Capacities and dead-load factors are typed with their sources; omitted optional values print \"not checked\", never zero. See the lateral-wind-diaphragm-shearwall example.", bold: true }] },
      ],
    },
    {
      type: "add_field_block", itemId: DIAPHRAGM_BLOCK, sheetId: DIAPHRAGM_SHEAR_WALL_SHEET_EL, at: { x: 19, y: 52 }, textSize: 1.65,
      block: { template: "Diaphragm unit shear and chord force", title: "DIAPHRAGM SHEAR (SYNTHETIC CASE)", calc: { template: DIAPHRAGM_SHEAR_SHEET_ID, options: { ...SHOWCASE_DIAPHRAGM_OPTIONS } } },
    },
    {
      type: "add_field_block", itemId: SHEAR_WALL_BLOCK, sheetId: DIAPHRAGM_SHEAR_WALL_SHEET_EL, at: { x: 182, y: 52 }, textSize: 1.65,
      block: { template: "Shear wall unit shear and hold-down tension", title: "SHEAR WALL UNIT SHEAR (SYNTHETIC CASE)", calc: { template: SHEAR_WALL_UNIT_SHEAR_SHEET_ID, options: { ...SHOWCASE_SHEAR_WALL_OPTIONS } } },
    },
  ];
}
